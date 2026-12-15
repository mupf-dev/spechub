import type { ColumnType, Generated, Selectable } from 'kysely';

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;

export type RevisionStatus = 'draft' | 'in_review' | 'approved' | 'superseded' | 'rejected';
export type Priority = 'must' | 'should' | 'could';
export type ActorKind = 'human' | 'agent' | 'system';
/** Project approval mode (REQ-1.28, ADR-20). */
export type ApprovalMode = 'team' | 'solo';
/** Decisions taken in a chat with an agent (REQ-1.29, ADR-21). */
export type ChatDecisionsMode = 'off' | 'confirm' | 'delegation';
export type ChatDecisionAction =
  | 'approve_revision'
  | 'accept_decision'
  | 'reject_decision'
  | 'resolve_thread'
  | 'answer_question'
  | 'deviation.approve';
export type ChatDecisionStatus = 'pending' | 'confirmed' | 'discarded' | 'applied';
/** Workspace-level chat decision actions (catalogs, REQ-2.15); stored without project. */
export type CatalogChatDecisionAction = 'catalog.approve';
export type AnyChatDecisionAction = ChatDecisionAction | CatalogChatDecisionAction;
/** Chat origin stored with an approval or a decided decision (ADR-21). */
export type ChatOriginJson = {
  chatDecisionId: string;
  mode: 'confirm' | 'delegation';
  agentId: string;
  agentLabel: string;
  tokenId: string;
  quote: string;
  recordedAt: string;
};
export type ChatDecisionTargetJson = {
  spec?: string;
  revision?: number;
  decision?: string;
  thread?: string;
  question?: string;
  catalog?: string;
  /** `deviation.approve`: control ID in `catalog`. */
  control?: string;
};
export type ChatDecisionPayloadJson = {
  overrideReason?: string;
  supersedes?: string;
  reason?: string;
  answer?: string;
};

export interface WorkspacesTable {
  id: Generated<string>;
  name: string;
  created_at: Timestamp;
  catalog_approval_mode: Generated<ApprovalMode>;
  catalog_required_approvals: Generated<number>;
  catalog_chat_decisions: Generated<ChatDecisionsMode>;
  version: Generated<number>;
  /** Who must use a second factor (local accounts, REQ-1.33). */
  mfa_required: Generated<MfaRequired>;
}

export interface UsersTable {
  id: Generated<string>;
  workspace_id: string;
  issuer: string;
  subject: string;
  email: string | null;
  display_name: string;
  is_workspace_admin: Generated<boolean>;
  created_at: Timestamp;
  last_login_at: NullableTimestamp;
  /** scrypt hash, local accounts only (ADR-25). */
  password_hash: ColumnType<string | null, string | null | undefined, string | null>;
  password_changed_at: NullableTimestamp;
  disabled_at: NullableTimestamp;
  failed_logins: Generated<number>;
  locked_until: NullableTimestamp;
  /** The user corrected the display name (REQ-1.38); OIDC sign-ins no longer overwrite it. */
  display_name_set_by_user: Generated<boolean>;
  /** Personal data erased (crypto-shredding, ADR-26); name and e-mail are placeholders. */
  erased_at: NullableTimestamp;
}

/** Person keys for crypto-shredding (ADR-26); wrapped with the PERSONAL_DATA_KEY KEK. */
export interface PersonKeysTable {
  person_id: string;
  wrapped_key: string | null;
  kek_id: string | null;
  created_at: Generated<Date>;
  erased_at: NullableTimestamp;
}

export interface UserApiKeysTable {
  id: Generated<string>;
  user_id: string;
  prefix: string;
  secret_hash: string;
  name: string;
  created_at: Timestamp;
  expires_at: Timestamp;
  last_used_at: NullableTimestamp;
  revoked_at: NullableTimestamp;
  revoked_by: string | null;
}

export type AccountTokenKind = 'setup' | 'invite' | 'reset';

export interface AccountTokensTable {
  id: Generated<string>;
  kind: AccountTokenKind;
  token_hash: string;
  user_id: string | null;
  created_by: string | null;
  created_at: Timestamp;
  expires_at: Timestamp;
  used_at: NullableTimestamp;
}

export interface SessionsTable {
  id_hash: string;
  /** Public session id (REQ-1.37, migration 0015); the token hash is never shown. */
  id: Generated<string>;
  user_id: string;
  created_at: Timestamp;
  last_seen_at: Timestamp;
  expires_at: Timestamp;
  user_agent: string | null;
  /** Last full authentication: sign-in or re-authentication (REQ-1.33). */
  authenticated_at: Timestamp;
}

export type MfaRequired = 'off' | 'admins' | 'all';
export type MfaChallengePurpose = 'login' | 'enrol' | 'passkey_register' | 'reauth';

/** TOTP secret of a user (REQ-1.33); `confirmed_at` is null while the enrolment is pending. */
export interface UserTotpTable {
  user_id: string;
  secret_encrypted: string;
  confirmed_at: NullableTimestamp;
  /** Last accepted 30-second step (replay protection); bigint as string. */
  last_used_step: ColumnType<string, string | number | undefined, string | number>;
  created_at: Timestamp;
}

export interface UserPasskeysTable {
  id: Generated<string>;
  user_id: string;
  /** base64url credential id. */
  credential_id: string;
  /** COSE public key. */
  public_key: Buffer;
  counter: ColumnType<string, string | number | undefined, string | number>;
  transports: ColumnType<string[], string[] | undefined, string[]>;
  name: string;
  device_type: 'singleDevice' | 'multiDevice';
  backed_up: Generated<boolean>;
  aaguid: string | null;
  created_at: Timestamp;
  last_used_at: NullableTimestamp;
}

export interface UserRecoveryCodesTable {
  id: Generated<string>;
  user_id: string;
  code_hash: string;
  created_at: Timestamp;
  used_at: NullableTimestamp;
}

export interface MfaChallengesTable {
  id: Generated<string>;
  user_id: string;
  purpose: MfaChallengePurpose;
  token_hash: string | null;
  webauthn_challenge: string | null;
  attempts: Generated<number>;
  created_at: Timestamp;
  expires_at: Timestamp;
}

export interface ProjectsTable {
  id: Generated<string>;
  workspace_id: string;
  key: string;
  name: string;
  description: Generated<string>;
  required_approvals: Generated<number>;
  author_may_approve: Generated<boolean>;
  approval_mode: Generated<ApprovalMode>;
  chat_decisions: Generated<ChatDecisionsMode>;
  /** Who approves deviations (ADR-23). */
  deviation_approval: Generated<DeviationApproval>;
  /** Days before the deadline when `compliance.deviation_due` is emitted. */
  deviation_reminder_days: Generated<number>;
  /** Human members added as reviewers when a review is requested without reviewers (REQ-1.32). */
  default_reviewers: Generated<string[]>;
  version: Generated<number>;
  created_at: Timestamp;
  archived_at: NullableTimestamp;
}

/** One saved version of a working agreement (REQ-1.32); project_id null = workspace default. */
export interface WorkingAgreementVersionsTable {
  id: Generated<string>;
  workspace_id: string;
  project_id: string | null;
  version: number;
  text: string;
  note: Generated<string>;
  author_kind: 'human' | 'system';
  author_user_id: string | null;
  author_label: string;
  created_at: Generated<Date>;
}

export interface ProjectMembersTable {
  project_id: string;
  user_id: string;
  role: 'admin' | 'maintainer' | 'contributor' | 'reader';
}

export interface ProjectCountersTable {
  project_id: string;
  kind: string;
  value: number;
}

export interface SpecsTable {
  id: Generated<string>;
  project_id: string;
  number: number;
  title: string;
  owner_label: Generated<string>;
  owner_user_id: string | null;
  tags: ColumnType<string[], string[] | undefined, string[]>;
  requirement_counter: Generated<number>;
  revision_counter: Generated<number>;
  archived_at: NullableTimestamp;
  version: Generated<number>;
  created_at: Timestamp;
}

export interface SpecRevisionsTable {
  id: Generated<string>;
  spec_id: string;
  number: number;
  status: RevisionStatus;
  based_on: number | null;
  context: Generated<string>;
  goals: Generated<string>;
  non_goals: Generated<string>;
  constraints: Generated<string>;
  open_questions: Generated<string>;
  author_kind: ActorKind;
  author_user_id: string | null;
  author_agent_id: string | null;
  author_label: string;
  created_at: Timestamp;
  submitted_at: NullableTimestamp;
  decided_at: NullableTimestamp;
  approved_at: NullableTimestamp;
  approved_by: ColumnType<string[], string[] | undefined, string[]>;
  version: Generated<number>;
}

export interface RequirementCountersTable {
  spec_id: string;
  requirement_number: number;
  criterion_counter: number;
}

export interface RequirementsTable {
  id: Generated<string>;
  revision_id: string;
  number: number;
  priority: Priority;
  text: string;
  position: number;
}

export interface AcceptanceCriteriaTable {
  id: Generated<string>;
  requirement_id: string;
  number: number;
  text: string;
  position: number;
}

export interface AuditLogTable {
  id: Generated<string>;
  at: Timestamp;
  project_id: string | null;
  actor_kind: ActorKind;
  actor_user_id: string | null;
  actor_agent_id: string | null;
  actor_token_id: string | null;
  actor_label: string;
  action: string;
  object_type: string;
  object_id: string;
  before: unknown;
  after: unknown;
  request_id: string | null;
  prev_hash: string | null;
  hash: string;
  /** 1: legacy clear-text entry; 2: personal fields encrypted (ADR-26). */
  format: Generated<number>;
  /** Original format-1 hash of an entry converted by migration 0016 (ADR-26). */
  legacy_hash: string | null;
}

export type DecisionStatusValue = 'proposed' | 'accepted' | 'rejected' | 'superseded';

export type DecisionOptionJson = {
  name: string;
  description: string;
  pros: string[];
  cons: string[];
};

export interface DecisionsTable {
  id: Generated<string>;
  project_id: string;
  number: number;
  title: string;
  status: DecisionStatusValue;
  scope: 'project' | 'spec';
  context: Generated<string>;
  options: ColumnType<DecisionOptionJson[], string | undefined, string>;
  decision: Generated<string>;
  consequences: Generated<string>;
  specs: ColumnType<string[], string[] | undefined, string[]>;
  requirements: ColumnType<string[], string[] | undefined, string[]>;
  decider_label: string | null;
  decider_user_id: string | null;
  decided_at: NullableTimestamp;
  decision_date: string;
  origin_kind: ActorKind;
  origin_actor: string;
  origin_task: string | null;
  origin_user_id: string | null;
  origin_agent_id: string | null;
  supersedes: number | null;
  superseded_by: number | null;
  rejection_reason: string | null;
  decided_via_chat: ColumnType<ChatOriginJson | null, string | null | undefined, string | null>;
  version: Generated<number>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ExternalRefsTable {
  id: Generated<string>;
  project_id: string;
  spec_id: string | null;
  task_id: Generated<string | null>;
  system: string;
  type: string;
  url: string;
  external_id: string | null;
  created_by_kind: ActorKind;
  created_by_user_id: string | null;
  created_by_agent_id: string | null;
  created_by_label: string;
  created_at: Timestamp;
}

export interface SpecSearchTable {
  revision_id: string;
  spec_id: string;
  tsv: string;
}

export type AnchorKind = 'section' | 'requirement' | 'criterion';

export interface ReviewRequestsTable {
  id: Generated<string>;
  revision_id: string;
  requested_by_kind: ActorKind;
  requested_by_user_id: string | null;
  requested_by_agent_id: string | null;
  requested_by_label: string;
  requested_at: Timestamp;
  closed_at: NullableTimestamp;
  closed_reason: 'withdrawn' | 'approved' | 'rejected' | null;
}

export interface ReviewReviewersTable {
  review_id: string;
  user_id: string;
}

export interface RevisionApprovalsTable {
  revision_id: string;
  user_id: string;
  approved_at: Timestamp;
  override: Generated<boolean>;
  override_reason: string | null;
  /** Open points at the time of an override approval (solo mode), else null. */
  open_points: ColumnType<OpenPointsJson | null, string | null | undefined, string | null>;
  via_chat: ColumnType<ChatOriginJson | null, string | null | undefined, string | null>;
}

export type OpenPointsJson = {
  openComments: { id: string; anchor: { kind: AnchorKind; key: string } }[];
  blockingQuestions: { id: string }[];
};

/** Anchors of comments on catalog revisions (phase 7). */
export type CatalogAnchorKind = 'catalog' | 'group' | 'control';

/**
 * Comment threads on a spec revision (project_id, revision_id, spec anchors) or, since phase 7,
 * on a catalog revision (catalog_revision_id, catalog anchors, no project).
 */
export interface CommentThreadsTable {
  id: Generated<string>;
  project_id: string | null;
  revision_id: string | null;
  catalog_revision_id: ColumnType<string | null, string | null | undefined, string | null>;
  anchor_kind: AnchorKind | CatalogAnchorKind;
  anchor_key: string;
  resolved_at: NullableTimestamp;
  resolved_by_label: string | null;
  resolved_by_user_id: string | null;
  resolved_by_agent_id: string | null;
  created_at: Timestamp;
}

export interface CommentsTable {
  id: Generated<string>;
  thread_id: string;
  parent_id: string | null;
  body: string;
  author_kind: ActorKind;
  author_user_id: string | null;
  author_agent_id: string | null;
  author_label: string;
  created_at: Timestamp;
  edited_at: NullableTimestamp;
  version: Generated<number>;
}

export type FollowUpJson = { type: 'decision' | 'revision'; key: string };

export interface QuestionsTable {
  id: Generated<string>;
  project_id: string;
  spec_id: string | null;
  task_key: string | null;
  anchor_kind: AnchorKind | null;
  anchor_key: string | null;
  text: string;
  blocking: Generated<boolean>;
  status: 'open' | 'answered';
  asked_by_kind: ActorKind;
  asked_by_user_id: string | null;
  asked_by_agent_id: string | null;
  asked_by_label: string;
  asked_at: Timestamp;
  answer: string | null;
  answered_by_label: string | null;
  answered_by_user_id: string | null;
  answered_at: NullableTimestamp;
  follow_ups: ColumnType<FollowUpJson[], string | undefined, string>;
  version: Generated<number>;
}

export type TaskStatus = 'todo' | 'in_progress' | 'blocked' | 'in_review' | 'done';
export type EvidenceType = 'pr' | 'commit' | 'test_run' | 'other';

/** One stored change of a stale task (ADR-15): a linked key whose content changed or vanished. */
export type StaleChangeJson = {
  key: string;
  change: 'changed' | 'removed';
  /** Requirements carry text and priority, criteria only text; null when added/removed. */
  before: { text: string; priority?: Priority } | null;
  after: { text: string; priority?: Priority } | null;
};

export interface PlansTable {
  id: Generated<string>;
  project_id: string;
  spec_id: string;
  number: number;
  title: string;
  approach: Generated<string>;
  revision: number;
  stale: Generated<boolean>;
  stale_since: NullableTimestamp;
  created_by_kind: ActorKind;
  created_by_user_id: string | null;
  created_by_agent_id: string | null;
  created_by_label: string;
  version: Generated<number>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface TasksTable {
  id: Generated<string>;
  project_id: string;
  plan_id: string;
  number: number;
  title: string;
  description: Generated<string>;
  requirements: ColumnType<string[], string[] | undefined, string[]>;
  criteria: ColumnType<string[], string[] | undefined, string[]>;
  status: ColumnType<TaskStatus, TaskStatus | undefined, TaskStatus>;
  assignee_kind: 'human' | 'agent' | null;
  assignee_id: string | null;
  assignee_label: string | null;
  notes: Generated<string>;
  revision: number;
  stale: Generated<boolean>;
  stale_since: NullableTimestamp;
  stale_changes: ColumnType<StaleChangeJson[], string | undefined, string>;
  created_by_kind: ActorKind;
  created_by_user_id: string | null;
  created_by_agent_id: string | null;
  created_by_label: string;
  version: Generated<number>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface TaskDependenciesTable {
  task_id: string;
  depends_on_id: string;
}

export interface TaskEvidenceTable {
  id: Generated<string>;
  task_id: string;
  type: EvidenceType;
  url: string;
  label: string | null;
  added_by_kind: ActorKind;
  added_by_user_id: string | null;
  added_by_agent_id: string | null;
  added_by_label: string;
  added_at: Timestamp;
}

export type AgentScopeValue = 'read' | 'propose';

export interface AgentsTable {
  id: Generated<string>;
  workspace_id: string;
  name: string;
  description: Generated<string>;
  created_by: string;
  created_at: Timestamp;
  disabled_at: NullableTimestamp;
}

export interface AgentProjectScopesTable {
  agent_id: string;
  project_id: string;
  scope: AgentScopeValue;
}

export interface AgentTokensTable {
  id: Generated<string>;
  agent_id: string;
  prefix: string;
  secret_hash: string;
  name: string;
  created_by: string;
  created_at: Timestamp;
  expires_at: Timestamp;
  last_used_at: NullableTimestamp;
  revoked_at: NullableTimestamp;
}

// Phase 6: outbox, webhooks, adapter deliveries (ADR-12)

export type DeliveryStatus = 'pending' | 'succeeded' | 'failed';

export interface DomainEventsTable {
  id: Generated<string>;
  seq: Generated<string>;
  project_id: string;
  type: string;
  /** Written as JSON text, read back parsed. */
  payload: ColumnType<unknown, string, string>;
  created_at: Timestamp;
  dispatched_at: NullableTimestamp;
}

export interface WebhooksTable {
  id: Generated<string>;
  project_id: string;
  url: string;
  description: Generated<string>;
  events: string[];
  secret_encrypted: string;
  active: Generated<boolean>;
  version: Generated<number>;
  created_by: string;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface WebhookDeliveriesTable {
  id: Generated<string>;
  webhook_id: string;
  event_id: string;
  status: Generated<DeliveryStatus>;
  attempt: Generated<number>;
  response_code: number | null;
  last_error: string | null;
  duration_ms: number | null;
  created_at: Timestamp;
  next_attempt_at: Timestamp;
  retry_until: Timestamp;
  last_attempt_at: NullableTimestamp;
  delivered_at: NullableTimestamp;
}

export interface AdapterDeliveriesTable {
  id: Generated<string>;
  adapter_id: string;
  event_id: string;
  status: Generated<DeliveryStatus>;
  attempt: Generated<number>;
  last_error: string | null;
  created_at: Timestamp;
  next_attempt_at: Timestamp;
  retry_until: Timestamp;
  delivered_at: NullableTimestamp;
}

export interface AgentMandatesTable {
  id: Generated<string>;
  /** Null for workspace-level (catalog) mandates. */
  project_id: string | null;
  workspace_id: string;
  user_id: string;
  agent_id: string;
  actions: ColumnType<AnyChatDecisionAction[], AnyChatDecisionAction[], AnyChatDecisionAction[]>;
  created_at: Timestamp;
  expires_at: Timestamp;
  revoked_at: NullableTimestamp;
  revoked_by: string | null;
}

export interface ChatDecisionsTable {
  id: Generated<string>;
  /** Null for workspace-level (catalog) decisions. */
  project_id: string | null;
  workspace_id: string;
  user_id: string;
  agent_id: string;
  token_id: string;
  mandate_id: string | null;
  mode: 'confirm' | 'delegation';
  action: AnyChatDecisionAction;
  target: ColumnType<ChatDecisionTargetJson, string, string>;
  payload: ColumnType<ChatDecisionPayloadJson, string | undefined, string>;
  quote: string;
  status: Generated<ChatDecisionStatus>;
  created_at: Timestamp;
  decided_at: NullableTimestamp;
}

// Phase 7: compliance catalogs (SPEC-2, ADR-17, ADR-24)

export type WorkspaceRole = 'compliance_manager';
export type CatalogKind = 'external' | 'internal';

/** Source and licence of a catalog (ADR-19). */
export type CatalogSourceJson = {
  publisher: string;
  url: string | null;
  edition: string;
  publishedAt: string | null;
  licence: string;
  attribution: string;
  textRestricted: boolean;
};

/** OSCAL-like property / link; unknown fields pass through (ADR-24). */
export type CatalogPropJson = { name: string; value: string; [k: string]: unknown };
export type CatalogLinkJson = { href: string; [k: string]: unknown };

/** Revision metadata (ADR-24: title, version, published, last-modified, props, links). */
export type CatalogMetadataJson = {
  title?: string | undefined;
  version?: string | undefined;
  published?: string | null | undefined;
  lastModified?: string | null | undefined;
  oscalVersion?: string | undefined;
  props?: CatalogPropJson[] | undefined;
  links?: CatalogLinkJson[] | undefined;
};

export interface WorkspaceRolesTable {
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  granted_by: string | null;
  granted_at: Timestamp;
}

export interface CatalogsTable {
  id: Generated<string>;
  workspace_id: string;
  key: string;
  title: string;
  description: Generated<string>;
  kind: CatalogKind;
  source: ColumnType<CatalogSourceJson, string, string>;
  revision_counter: Generated<number>;
  version: Generated<number>;
  created_by_label: string;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface CatalogRevisionsTable {
  id: Generated<string>;
  catalog_id: string;
  number: number;
  status: RevisionStatus;
  based_on: number | null;
  metadata: ColumnType<CatalogMetadataJson, string | undefined, string>;
  /** Opaque catalog-level OSCAL fields (params, back matter, …; ADR-24). */
  oscal_extra: ColumnType<unknown, string | null | undefined, string | null>;
  note: string | null;
  author_kind: ActorKind;
  author_user_id: string | null;
  author_agent_id: string | null;
  author_label: string;
  created_at: Timestamp;
  submitted_at: NullableTimestamp;
  decided_at: NullableTimestamp;
  approved_at: NullableTimestamp;
  approved_by: ColumnType<string[], string[] | undefined, string[]>;
  version: Generated<number>;
}

export interface CatalogGroupsTable {
  id: Generated<string>;
  revision_id: string;
  group_id: string;
  parent_id: string | null;
  class: string | null;
  title: string;
  position: number;
  extra: ColumnType<unknown, string | null | undefined, string | null>;
}

export interface CatalogControlsTable {
  id: Generated<string>;
  revision_id: string;
  control_id: string;
  group_id: string | null;
  parent_control_id: string | null;
  label: string | null;
  class: string | null;
  title: string;
  statement: string;
  guidance: string;
  props: ColumnType<CatalogPropJson[], string, string>;
  links: ColumnType<CatalogLinkJson[], string, string>;
  withdrawn: boolean;
  alt_id: string | null;
  position: number;
  extra: ColumnType<unknown, string | null | undefined, string | null>;
}

export interface CatalogRevisionApprovalsTable {
  revision_id: string;
  user_id: string;
  approved_at: Timestamp;
  override: Generated<boolean>;
  override_reason: string | null;
  open_points: ColumnType<CatalogOpenPointsJson | null, string | null | undefined, string | null>;
  via_chat: ColumnType<ChatOriginJson | null, string | null | undefined, string | null>;
}

export type CatalogOpenPointsJson = {
  openComments: { id: string; anchor: { kind: CatalogAnchorKind; key: string } }[];
};

export interface AgentCatalogScopesTable {
  agent_id: string;
  catalog_id: string | null;
  scope: AgentScopeValue;
}

export interface CatalogUpdateSourcesTable {
  catalog_id: string;
  kind: 'url';
  url: string;
  format: 'oscal-json';
  check_interval: 'daily' | 'weekly';
  last_checked_at: NullableTimestamp;
  last_sha256: string | null;
  last_status: string | null;
  version: Generated<number>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

// Phase 7, milestone 2: subscriptions and applicability (REQ-2.3–2.6, REQ-2.12, REQ-2.13)

export type DeviationApproval = 'maintainer' | 'compliance_manager' | 'both';
export type ApplicabilityStatus = 'applicable' | 'not_applicable' | 'deviation';
export type ApplicabilityScope = 'requirements' | 'project';
export type DeviationState = 'proposed' | 'approved' | 'overdue' | 'closed';
export type SubscriptionSelectionJson = { all: true } | { groups: string[]; controls: string[] };

/** One approval of a deviation (ADR-23); `roles` = the roles it counts for. */
export type DeviationApprovalJson = {
  userId: string;
  label: string;
  roles: ('maintainer' | 'compliance_manager' | 'owner')[];
  at: string;
  viaChat?: ChatOriginJson | null;
};

export type ControlDiffFieldsJson = {
  label: string | null;
  title: string;
  statement: string;
  guidance: string;
  withdrawn: boolean;
};

/**
 * Why an applicability row is stale (REQ-2.6, ADR-15): its control changed in a subscription
 * upgrade, or a mapped requirement changed or vanished in a spec approval.
 */
export type ApplicabilityStaleChangeJson =
  | {
      kind: 'control';
      control: string;
      /** `renamed`: matched by alt-identifier; the row moved to the new ID. */
      change: 'changed' | 'removed' | 'renamed';
      previousId: string | null;
      fromRevision: number;
      toRevision: number;
      before: ControlDiffFieldsJson | null;
      after: ControlDiffFieldsJson | null;
    }
  | {
      kind: 'requirement';
      requirement: string;
      change: 'changed' | 'removed';
      fromRevision: number;
      toRevision: number;
      before: { text: string; priority?: Priority } | null;
      after: { text: string; priority?: Priority } | null;
    };

export interface CatalogSubscriptionsTable {
  id: Generated<string>;
  project_id: string;
  catalog_id: string;
  revision_id: string;
  selection: ColumnType<SubscriptionSelectionJson, string | undefined, string>;
  version: Generated<number>;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ControlApplicabilityTable {
  id: Generated<string>;
  project_id: string;
  catalog_id: string;
  control_id: string;
  status: ApplicabilityStatus;
  scope: ApplicabilityScope | null;
  requirements: ColumnType<string[], string[] | undefined, string[]>;
  justification: Generated<string>;
  decision: string | null;
  deviation_owner: string | null;
  deviation_deadline: ColumnType<string | null, string | null | undefined, string | null>;
  follow_up_task: string | null;
  deviation_state: DeviationState | null;
  deviation_approvals: ColumnType<DeviationApprovalJson[], string | undefined, string>;
  approved_by: ColumnType<string[], string[] | undefined, string[]>;
  approved_at: NullableTimestamp;
  reminded_at: NullableTimestamp;
  stale: Generated<boolean>;
  stale_since: NullableTimestamp;
  stale_changes: ColumnType<ApplicabilityStaleChangeJson[], string | undefined, string>;
  archived_at: NullableTimestamp;
  updated_by_label: string;
  created_at: Timestamp;
  updated_at: Timestamp;
  version: Generated<number>;
}

/** Proposed applicability (`ApplicabilityInput`, stored as given after validation). */
export type ApplicabilityInputJson = {
  status: ApplicabilityStatus;
  scope?: ApplicabilityScope | null;
  requirements?: string[];
  justification?: string;
  decision?: string | null;
  deviation?: { owner: string; deadline: string; followUpTask?: string | null } | null;
};

export interface ApplicabilityProposalsTable {
  id: Generated<string>;
  project_id: string;
  catalog_id: string;
  control_id: string;
  proposed: ColumnType<ApplicabilityInputJson, string, string>;
  note: Generated<string>;
  state: Generated<'open' | 'accepted' | 'rejected'>;
  proposed_by_kind: 'human' | 'agent';
  proposed_by_user_id: string | null;
  proposed_by_agent_id: string | null;
  proposed_by_label: string;
  created_at: Timestamp;
  decided_at: NullableTimestamp;
  decided_by_label: string | null;
  reason: string | null;
  version: Generated<number>;
}

export interface Database {
  workspaces: WorkspacesTable;
  users: UsersTable;
  sessions: SessionsTable;
  person_keys: PersonKeysTable;
  account_tokens: AccountTokensTable;
  user_api_keys: UserApiKeysTable;
  user_totp: UserTotpTable;
  user_passkeys: UserPasskeysTable;
  user_recovery_codes: UserRecoveryCodesTable;
  mfa_challenges: MfaChallengesTable;
  projects: ProjectsTable;
  project_members: ProjectMembersTable;
  project_counters: ProjectCountersTable;
  specs: SpecsTable;
  spec_revisions: SpecRevisionsTable;
  requirement_counters: RequirementCountersTable;
  requirements: RequirementsTable;
  acceptance_criteria: AcceptanceCriteriaTable;
  audit_log: AuditLogTable;
  working_agreement_versions: WorkingAgreementVersionsTable;
  decisions: DecisionsTable;
  external_refs: ExternalRefsTable;
  spec_search: SpecSearchTable;
  review_requests: ReviewRequestsTable;
  review_reviewers: ReviewReviewersTable;
  revision_approvals: RevisionApprovalsTable;
  comment_threads: CommentThreadsTable;
  comments: CommentsTable;
  questions: QuestionsTable;
  plans: PlansTable;
  tasks: TasksTable;
  task_dependencies: TaskDependenciesTable;
  task_evidence: TaskEvidenceTable;
  agents: AgentsTable;
  agent_project_scopes: AgentProjectScopesTable;
  agent_tokens: AgentTokensTable;
  domain_events: DomainEventsTable;
  webhooks: WebhooksTable;
  webhook_deliveries: WebhookDeliveriesTable;
  adapter_deliveries: AdapterDeliveriesTable;
  agent_mandates: AgentMandatesTable;
  chat_decisions: ChatDecisionsTable;
  workspace_roles: WorkspaceRolesTable;
  catalogs: CatalogsTable;
  catalog_revisions: CatalogRevisionsTable;
  catalog_groups: CatalogGroupsTable;
  catalog_controls: CatalogControlsTable;
  catalog_revision_approvals: CatalogRevisionApprovalsTable;
  agent_catalog_scopes: AgentCatalogScopesTable;
  catalog_update_sources: CatalogUpdateSourcesTable;
  catalog_subscriptions: CatalogSubscriptionsTable;
  control_applicability: ControlApplicabilityTable;
  applicability_proposals: ApplicabilityProposalsTable;
}

export type ProjectRow = Selectable<ProjectsTable>;
export type SpecRow = Selectable<SpecsTable>;
export type RevisionRow = Selectable<SpecRevisionsTable>;
export type UserRow = Selectable<UsersTable>;
export type AccountTokenRow = Selectable<AccountTokensTable>;
export type UserPasskeyRow = Selectable<UserPasskeysTable>;
export type MfaChallengeRow = Selectable<MfaChallengesTable>;
export type DecisionRow = Selectable<DecisionsTable>;
export type ExternalRefRow = Selectable<ExternalRefsTable>;
export type ReviewRequestRow = Selectable<ReviewRequestsTable>;
export type CommentThreadRow = Selectable<CommentThreadsTable>;
export type CommentRow = Selectable<CommentsTable>;
export type QuestionRow = Selectable<QuestionsTable>;
export type AuditLogRow = Selectable<AuditLogTable>;
export type PlanRow = Selectable<PlansTable>;
export type TaskRow = Selectable<TasksTable>;
export type AgentRow = Selectable<AgentsTable>;
export type AgentTokenRow = Selectable<AgentTokensTable>;
export type TaskEvidenceRow = Selectable<TaskEvidenceTable>;
export type WebhookRow = Selectable<WebhooksTable>;
export type WebhookDeliveryRow = Selectable<WebhookDeliveriesTable>;
export type DomainEventRow = Selectable<DomainEventsTable>;
export type AgentMandateRow = Selectable<AgentMandatesTable>;
export type ChatDecisionRow = Selectable<ChatDecisionsTable>;
export type WorkspaceRow = Selectable<WorkspacesTable>;
export type WorkingAgreementVersionRow = Selectable<WorkingAgreementVersionsTable>;
export type CatalogRow = Selectable<CatalogsTable>;
export type CatalogRevisionRow = Selectable<CatalogRevisionsTable>;
export type CatalogGroupRow = Selectable<CatalogGroupsTable>;
export type CatalogControlRow = Selectable<CatalogControlsTable>;
export type CatalogUpdateSourceRow = Selectable<CatalogUpdateSourcesTable>;
export type CatalogSubscriptionRow = Selectable<CatalogSubscriptionsTable>;
export type ControlApplicabilityRow = Selectable<ControlApplicabilityTable>;
export type ApplicabilityProposalRow = Selectable<ApplicabilityProposalsTable>;
