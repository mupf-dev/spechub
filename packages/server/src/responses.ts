import type {
  AgentScopeChange,
  AgentTokenView,
  AgentView,
  AuditEntryView,
  AuditPage,
  CommentThreadView,
  CommentView,
  ContextBundle,
  CoverageView,
  CreatedAgentToken,
  DecisionSummary,
  DecisionTrace,
  DecisionView,
  ExternalRefView,
  MemberView,
  MeView,
  MyReviewItem,
  InboxCount,
  InboxItem,
  InboxView,
  PlanSummary,
  PlanView,
  ProjectView,
  QuestionView,
  RequirementTrace,
  ReviewView,
  RevisionSummary,
  SearchHit,
  SpecDiff,
  SpecSummary,
  SpecTrace,
  SpecView,
  TaskSummary,
  TaskTraceView,
  TaskView,
  UserView,
} from '@spechub/core';
import { INBOX_KINDS } from '@spechub/core';
import { z } from 'zod';

/**
 * Response schemas of the REST API (REQ-1.19, ADR-16). Objects are "loose": unknown extra
 * fields pass through unchanged, so a schema can never silently strip data. The compile-time
 * checks at the end keep every schema in step with the core view type it documents.
 */
const o = z.looseObject;
const ts = z.string().describe('ISO 8601 timestamp');
const nts = ts.nullable();
const actorKind = z.enum(['human', 'agent', 'system']);
const priority = z.enum(['must', 'should', 'could']);
const revisionStatus = z.enum(['draft', 'in_review', 'approved', 'superseded', 'rejected']);
const role = z.enum(['admin', 'maintainer', 'contributor', 'reader']);
const decisionStatus = z.enum(['proposed', 'accepted', 'rejected', 'superseded']);
const taskStatus = z.enum(['todo', 'in_progress', 'blocked', 'in_review', 'done']);
const agentScope = z.enum(['read', 'propose']);
const changeKind = z.enum(['added', 'removed', 'changed', 'unchanged']);
const coverageStatus = z.enum(['uncovered', 'covered', 'done', 'evidenced']);
const approvalMode = z
  .enum(['team', 'solo'])
  .describe('solo: one approval, author may approve (REQ-1.28)');

const chatDecisionsMode = z
  .enum(['off', 'confirm', 'delegation'])
  .describe('Decisions from a chat with an agent (REQ-1.29): delegation only in solo mode');
/** Chat origin of an approval or decision (REQ-1.29, ADR-21). */
export const chatOrigin = o({
  chatDecisionId: z.string(),
  mode: z.enum(['confirm', 'delegation']),
  agentId: z.string(),
  agentLabel: z.string(),
  tokenId: z.string(),
  quote: z.string().describe('The statement of the human, verbatim'),
  recordedAt: ts,
}).describe('Set when decided in a chat with an agent ("im Chat entschieden")');

export const pageOf = <T extends z.ZodType>(item: T) =>
  o({
    items: z.array(item),
    nextCursor: z.string().nullable().describe('Cursor of the next page (null: last page)'),
  });

/** RFC 9457 problem document with SpecHub's `code` and `hint` (ADR-16). */
export const problemResponse = o({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  code: z.string().describe('Stable machine-readable error code'),
  hint: z.string().optional().describe('What to do instead'),
  instance: z.string().optional(),
  requestId: z.string().optional(),
  issues: z.array(o({ path: z.string(), message: z.string() })).optional(),
  details: z.unknown().optional(),
}).describe('Problem document (application/problem+json)');

export const noContent = z.null().describe('No content');

export const userView = o({
  id: z.string(),
  displayName: z.string(),
  email: z.string().nullable(),
  isWorkspaceAdmin: z.boolean(),
});

export const projectView = o({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  requiredApprovals: z.number().int(),
  authorMayApprove: z.boolean(),
  approvalMode,
  chatDecisions: chatDecisionsMode,
  deviationApproval: z
    .enum(['maintainer', 'compliance_manager', 'both'])
    .describe('Who approves compliance deviations (ADR-23)'),
  deviationReminderDays: z
    .number()
    .int()
    .describe('Days before a deviation deadline when compliance.deviation_due is emitted'),
  defaultReviewers: z
    .array(z.string())
    .describe('User ids requested as reviewers when a review is requested without reviewers'),
  version: z.number().int(),
  createdAt: ts,
  myRole: role.nullable(),
});

export const memberView = o({
  userId: z.string(),
  displayName: z.string(),
  email: z.string().nullable(),
  role,
});

const criterionView = o({ key: z.string(), number: z.number().int(), text: z.string() });
const requirementView = o({
  key: z.string(),
  number: z.number().int(),
  priority,
  text: z.string(),
  criteria: z.array(criterionView),
});
const revisionView = o({
  number: z.number().int(),
  status: revisionStatus,
  basedOn: z.number().int().nullable(),
  baseOutdated: z.boolean(),
  approved: z.boolean(),
  author: z.string(),
  authorKind: actorKind,
  createdAt: ts,
  submittedAt: nts,
  approvedAt: nts,
  approvedBy: z.array(z.string()),
  version: z.number().int(),
});

const anchorRef = o({ kind: z.enum(['section', 'requirement', 'criterion']), key: z.string() });
const approvalView = o({
  userId: z.string(),
  displayName: z.string(),
  approvedAt: ts,
  override: z.boolean(),
  overrideReason: z.string().nullable(),
  openPoints: o({
    openComments: z.array(o({ id: z.string(), anchor: anchorRef })),
    blockingQuestions: z.array(o({ id: z.string() })),
  }).nullable(),
  viaChat: chatOrigin.nullable(),
});

export const specView = o({
  key: z.string(),
  number: z.number().int(),
  title: z.string(),
  owner: z.string(),
  tags: z.array(z.string()),
  archived: z.boolean(),
  version: z.number().int().describe('Spec metadata version (ETag of spec-level writes)'),
  revision: revisionView.extend({
    approvals: z.array(approvalView),
    approvedWithOverride: z.boolean(),
  }),
  content: o({
    context: z.string(),
    goals: z.string(),
    nonGoals: z.string(),
    constraints: z.string(),
    openQuestions: z.string(),
    requirements: z.array(requirementView),
  }),
  latestApprovedRevision: z.number().int().nullable(),
});

export const specSummary = o({
  key: z.string(),
  number: z.number().int(),
  title: z.string(),
  owner: z.string(),
  tags: z.array(z.string()),
  archived: z.boolean(),
  latestApprovedRevision: z.number().int().nullable(),
  latestRevision: z.number().int(),
  latestStatus: revisionStatus,
  openDrafts: z.number().int(),
});

export const revisionSummary = o({
  number: z.number().int(),
  status: revisionStatus,
  basedOn: z.number().int().nullable(),
  author: z.string(),
  createdAt: ts,
  approvedAt: nts,
  version: z.number().int(),
});

const prioText = o({ priority, text: z.string() });
export const specDiff = o({
  sections: z.array(
    o({ section: z.string(), change: changeKind, before: z.string(), after: z.string() }),
  ),
  requirements: z.array(
    o({
      key: z.string(),
      change: changeKind,
      before: prioText.nullable(),
      after: prioText.nullable(),
      criteria: z.array(
        o({
          key: z.string(),
          change: changeKind,
          before: z.string().nullable(),
          after: z.string().nullable(),
        }),
      ),
    }),
  ),
});

const decisionOrigin = o({ kind: actorKind, actor: z.string(), task: z.string().nullable() });
export const decisionView = o({
  key: z.string(),
  number: z.number().int(),
  title: z.string(),
  scope: z.enum(['project', 'spec']),
  context: z.string(),
  options: z.array(
    o({
      name: z.string(),
      description: z.string(),
      pros: z.array(z.string()),
      cons: z.array(z.string()),
    }),
  ),
  decision: z.string(),
  consequences: z.string(),
  specs: z.array(z.string()),
  requirements: z.array(z.string()),
  originTask: z.string().nullable(),
  status: decisionStatus,
  decider: z.string().nullable(),
  decidedAt: nts,
  date: z.string(),
  origin: decisionOrigin,
  supersedes: z.string().nullable(),
  supersededBy: z.string().nullable(),
  version: z.number().int(),
  createdAt: ts,
  rejectionReason: z.string().nullable(),
  decidedViaChat: chatOrigin.nullable(),
});

export const decisionSummary = o({
  key: z.string(),
  number: z.number().int(),
  title: z.string(),
  status: decisionStatus,
  scope: z.enum(['project', 'spec']),
  date: z.string(),
  specs: z.array(z.string()),
  requirements: z.array(z.string()),
  origin: decisionOrigin,
  excerpt: z
    .string()
    .describe('Plain text: first paragraph or list item of `decision`, at most 280 characters'),
});

const evidenceType = z.enum(['pr', 'commit', 'test_run', 'other']);
const requirementState = z
  .enum(['current', 'removed', 'draft_only'])
  .describe(
    'current: in the latest approved revision; removed: only in earlier approved revisions; draft_only: never approved',
  );

const traceTask = o({
  key: z.string(),
  title: z.string(),
  status: taskStatus,
  stale: z.boolean(),
  plan: z.string(),
  evidence: z.number().int().describe('Number of evidence entries'),
  evidenceItems: z.array(o({ type: evidenceType, url: z.string(), label: z.string().nullable() })),
});

export const requirementTrace = o({
  key: z.string(),
  spec: z.string(),
  priority,
  text: z.string(),
  revision: z.number().int(),
  latestApprovedRevision: z.number().int().nullable(),
  state: requirementState,
  criteria: z.array(o({ key: z.string(), text: z.string() })),
  decisions: z.array(decisionSummary),
  tasks: z.array(traceTask),
  controls: z
    .array(
      o({
        catalog: z.string(),
        revision: z.number().int().describe('Subscribed catalog revision'),
        id: z.string(),
        label: z.string().nullable(),
        title: z.string(),
        status: z.enum(['applicable', 'not_applicable', 'deviation']),
        scope: z.enum(['requirements', 'project']).nullable(),
        deviationState: z.enum(['proposed', 'approved', 'overdue', 'closed']).nullable(),
        stale: z.boolean(),
      }),
    )
    .describe('Subscribed controls mapped to the requirement (phase 7)'),
});

export const decisionTrace = o({
  decision: decisionSummary,
  specs: z.array(
    o({ key: z.string(), title: z.string(), latestApprovedRevision: z.number().int().nullable() }),
  ),
  requirements: z.array(
    o({
      key: z.string(),
      spec: z.string(),
      priority,
      text: z.string(),
      revision: z.number().int(),
      state: requirementState,
    }),
  ),
  tasks: z.array(traceTask),
});

export const specTrace = o({
  spec: z.string(),
  decisions: z.array(decisionSummary),
  requirements: z.array(o({ key: z.string(), decisions: z.array(z.string()) })),
});

export const searchHit = o({
  type: z.enum(['spec', 'decision', 'requirement', 'task', 'criterion', 'plan', 'control']),
  key: z.string(),
  title: z.string(),
  snippet: z.string().describe('HTML: escaped text, matches wrapped in <mark>'),
  revision: z.number().int().optional(),
  spec: z.string().optional(),
  catalog: z.string().optional().describe('Catalog key of a control hit'),
  project: z.string().nullable().describe('Project key; null for catalog controls'),
});

export const externalRefView = o({
  id: z.string(),
  system: z.string(),
  type: z.string(),
  url: z.string(),
  externalId: z.string().nullable(),
  createdAt: ts,
});

const anchor = o({
  kind: z.enum(['section', 'requirement', 'criterion']),
  key: z.string(),
});

export const reviewView = o({
  revision: z.number().int(),
  reviewers: z.array(
    o({
      userId: z.string(),
      displayName: z.string(),
      approvedAt: nts,
      override: z.boolean(),
      overrideReason: z.string().nullable(),
    }),
  ),
  requiredApprovals: z.number().int(),
  approvals: z.number().int(),
  approvalDetails: z.array(approvalView),
  approvedWithOverride: z.boolean(),
  approvalMode,
  open: z.boolean(),
  requestedBy: z.string(),
  requestedAt: ts,
});

export const myReviewItem = o({
  project: z.string(),
  spec: z.string(),
  revision: z.number().int(),
  title: z.string(),
  requestedBy: z.string(),
  requestedAt: ts,
  approvals: z.number().int(),
  requiredApprovals: z.number().int(),
  approvedByMe: z.boolean(),
});

const inboxKind = z.enum(INBOX_KINDS);
export const inboxItem = o({
  id: z.string().describe('Stable id: kind plus object'),
  kind: inboxKind,
  reason: z.enum([
    'review_requested',
    'approval_needed',
    'decision_proposed',
    'task_in_review',
    'chat_decision_pending',
    'question_blocking',
    'question_open',
    'catalog_approval_needed',
    'mapping_proposed',
    'deviation_approval_needed',
    'deviation_overdue',
    'deviation_due',
    'threads_open',
  ]),
  why: z.string().describe('Why the item waits for me (English sentence)'),
  project: z.string().nullable(),
  catalog: z.string().nullable(),
  key: z.string(),
  title: z.string(),
  since: ts,
  facts: o({
    by: z.string().nullable(),
    approvals: z.number().int().nullable(),
    requiredApprovals: z.number().int().nullable(),
    deadline: z.string().nullable(),
    count: z.number().int().nullable(),
  }),
  target: o({
    project: z.string().nullable(),
    spec: z.string().nullable(),
    revision: z.number().int().nullable(),
    decision: z.string().nullable(),
    task: z.string().nullable(),
    question: z.string().nullable(),
    catalog: z.string().nullable(),
    control: z.string().nullable(),
    chatDecision: z.string().nullable(),
  }).describe('Where the item is handled; unused fields are null'),
});
const inboxCounts = o(
  Object.fromEntries(INBOX_KINDS.map((k) => [k, z.number().int()])) as Record<
    (typeof INBOX_KINDS)[number],
    z.ZodNumber
  >,
);
export const inboxCount = o({
  total: z.number().int(),
  counts: inboxCounts,
  byProject: z.record(z.string(), z.number().int()).describe('Items per project key'),
});
export const inboxView = o({
  total: z.number().int(),
  counts: inboxCounts,
  byProject: z.record(z.string(), z.number().int()).describe('Items per project key'),
  items: z.array(inboxItem),
  truncated: z.array(inboxKind).describe('Kinds with more items than returned (50 per kind)'),
});

export const commentView = o({
  id: z.string(),
  threadId: z.string(),
  parentId: z.string().nullable(),
  anchor,
  body: z.string(),
  author: z.string(),
  authorKind: actorKind,
  authorId: z.string().nullable(),
  createdAt: ts,
  editedAt: nts,
  version: z.number().int(),
});

export const commentThreadView = o({
  id: z.string(),
  anchor,
  resolved: z.boolean(),
  resolvedBy: z.string().nullable(),
  resolvedAt: nts,
  comments: z.array(commentView),
});

export const questionView = o({
  id: z.string(),
  spec: z.string().nullable(),
  task: z.string().nullable(),
  anchor: anchor.nullable(),
  text: z.string(),
  blocking: z.boolean(),
  status: z.enum(['open', 'answered']),
  askedBy: z.string(),
  askedByKind: actorKind,
  askedAt: ts,
  answer: z.string().nullable(),
  answeredBy: z.string().nullable(),
  answeredAt: nts,
  followUps: z.array(o({ type: z.enum(['decision', 'revision']), key: z.string() })),
  version: z.number().int(),
});

export const auditEntryView = o({
  id: z.string(),
  at: ts,
  projectKey: z.string().nullable(),
  actor: o({
    kind: actorKind,
    id: z.string().nullable(),
    label: z.string(),
    tokenId: z.string().nullable().describe('Agent token or personal API key used for the write'),
    erased: z
      .enum(['erased', 'unreadable'])
      .optional()
      .describe(
        'REQ-1.38: label is a placeholder ("Erased person (#id8)" / "Unreadable (#id8)"); in before/after such values read { erased: true, label } or { unreadable: true, label }',
      ),
  }),
  action: z.string(),
  objectType: z.string(),
  objectId: z.string(),
  before: z.unknown(),
  after: z.unknown(),
  requestId: z.string().nullable(),
});

export const auditPage = o({
  items: z.array(auditEntryView),
  nextCursor: z.string().nullable(),
});

export const auditVerify = o({
  ok: z.boolean(),
  checked: z.number().int(),
  firstBrokenId: z.string().nullable(),
  legacy: o({
    entries: z.number().int().describe('Entries converted from format 1 by migration 0016'),
    recomputed: z
      .number()
      .int()
      .describe('Converted entries whose original hash was recomputed from decrypted content'),
    erased: z
      .number()
      .int()
      .describe('Converted entries of erased persons (covered by the chain and anchor only)'),
  }).describe('Crypto-shredding conversion (ADR-26)'),
});

const evidenceView = o({
  id: z.string(),
  type: z.enum(['pr', 'commit', 'test_run', 'other']),
  url: z.string(),
  label: z.string().nullable(),
  addedBy: z.string(),
  addedByKind: actorKind,
  addedAt: ts,
});
const assignee = o({ kind: z.enum(['human', 'agent']), id: z.string(), label: z.string() });
const staleChange = o({
  key: z.string(),
  change: z.enum(['changed', 'removed']),
  before: o({ text: z.string(), priority: priority.optional() }).nullable(),
  after: o({ text: z.string(), priority: priority.optional() }).nullable(),
});

export const taskSummary = o({
  key: z.string(),
  plan: z.string(),
  title: z.string(),
  status: taskStatus,
  assignee: assignee.nullable(),
  stale: z.boolean(),
  requirements: z.array(z.string()),
  criteria: z.array(z.string()),
  evidenceCount: z.number().int(),
});

export const taskView = o({
  key: z.string(),
  plan: z.string(),
  spec: z.string(),
  revision: z.number().int(),
  title: z.string(),
  description: z.string(),
  requirements: z.array(z.string()),
  criteria: z.array(z.string()),
  dependsOn: z.array(z.string()),
  dependents: z.array(z.string()),
  status: taskStatus,
  assignee: assignee.nullable(),
  notes: z.string(),
  evidence: z.array(evidenceView),
  stale: z.boolean(),
  staleSince: nts,
  staleChanges: z.array(staleChange),
  version: z.number().int(),
  createdAt: ts,
  updatedAt: ts,
});

const taskCounts = o({
  todo: z.number().int(),
  in_progress: z.number().int(),
  blocked: z.number().int(),
  in_review: z.number().int(),
  done: z.number().int(),
  total: z.number().int(),
});

export const planSummary = o({
  key: z.string(),
  spec: z.string(),
  revision: z.number().int(),
  latestApprovedRevision: z.number().int().nullable(),
  title: z.string(),
  stale: z.boolean(),
  staleSince: nts,
  version: z.number().int(),
  createdAt: ts,
  taskCounts,
  staleTaskCount: z.number().int(),
});

export const planView = o({
  key: z.string(),
  spec: z.string(),
  revision: z.number().int(),
  latestApprovedRevision: z.number().int().nullable(),
  title: z.string(),
  approach: z.string(),
  stale: z.boolean(),
  staleSince: nts,
  version: z.number().int(),
  createdAt: ts,
  updatedAt: ts,
  createdBy: z.string(),
  tasks: z.array(taskSummary),
});

const coverageCounts = o({
  uncovered: z.number().int(),
  covered: z.number().int(),
  done: z.number().int(),
  evidenced: z.number().int(),
  total: z.number().int(),
});

export const coverageView = o({
  spec: z.string(),
  revision: z.number().int(),
  summary: o({ requirements: coverageCounts, criteria: coverageCounts }),
  requirements: z.array(
    o({
      key: z.string(),
      priority,
      text: z.string(),
      status: coverageStatus,
      tasks: z.array(z.string()),
      criteria: z.array(
        o({
          key: z.string(),
          text: z.string(),
          status: coverageStatus,
          tasks: z.array(z.string()),
        }),
      ),
    }),
  ),
});

export const taskTraceView = o({
  task: taskView,
  revision: z.number().int(),
  requirements: z.array(
    o({
      key: z.string(),
      priority,
      text: z.string(),
      criteria: z.array(o({ key: z.string(), text: z.string() })),
      revision: z.number().int(),
      removed: z.boolean(),
    }),
  ),
  criteria: z.array(
    o({ key: z.string(), text: z.string(), revision: z.number().int(), removed: z.boolean() }),
  ),
  decisions: z.array(decisionSummary),
});

// Phase 5

const agentScopeView = o({ project: z.string(), scope: agentScope });
const agentCatalogScopeView = o({
  catalog: z.string().nullable().describe('Catalog key; null = all catalogs'),
  scope: agentScope,
});

export const agentView = o({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  createdBy: z.string().describe('User id of the creator'),
  createdAt: ts,
  disabled: z.boolean(),
  disabledAt: nts,
  scopes: z.array(agentScopeView).describe('Scopes in projects visible to the caller'),
  catalogScopes: z.array(agentCatalogScopeView).describe('Catalog scopes (REQ-2.16)'),
});

export const agentTokenView = o({
  id: z.string(),
  agentId: z.string(),
  name: z.string(),
  prefix: z.string().describe('Public lookup part of the token (sh_<prefix>_…)'),
  createdBy: z.string(),
  createdAt: ts,
  expiresAt: ts,
  lastUsedAt: nts.describe('Updated at most once per minute'),
  revokedAt: nts,
  status: z.enum(['active', 'expired', 'revoked']),
});

export const createdAgentToken = agentTokenView
  .extend({
    token: z
      .string()
      .describe('The bearer token sh_<prefix>_<secret>. Shown exactly once – store it now.'),
  })
  .describe('New token; the plaintext is never retrievable again');

export const agentScopeChange = o({
  agent: z.string(),
  project: z.string(),
  scope: agentScope.nullable(),
});

export const meView = z
  .discriminatedUnion('kind', [
    o({
      kind: z.literal('human'),
      id: z.string(),
      displayName: z.string(),
      email: z.string().nullable(),
      isWorkspaceAdmin: z.boolean(),
      projects: z.array(o({ project: z.string(), role })),
      workspaceRoles: z.array(z.enum(['compliance_manager'])),
    }),
    o({
      kind: z.literal('agent'),
      id: z.string(),
      name: z.string(),
      tokenId: z.string(),
      tokenExpiresAt: nts,
      scopes: z.array(agentScopeView),
      catalogScopes: z.array(agentCatalogScopeView),
    }),
  ])
  .describe('The caller: a human with project roles or an agent with its scopes');

export const contextBundle = o({
  markdown: z.string(),
  meta: o({
    spec: z.string(),
    revision: z.number().int(),
    approvedAt: nts,
    stale: z.boolean(),
    generatedAt: ts,
    controls: z
      .array(z.string())
      .describe('Controls in the "## Controls" section as CATALOG/controlId (phase 7)'),
  }),
});

export const markdownResponse = (description: string) => ({
  description,
  content: { 'text/markdown': { schema: z.string() } },
});

// ---------------------------------------------------------------------------------------------
// Compile-time checks: each schema's output equals the core view type (both directions).

type Same<S extends z.ZodType, T> = [z.output<S>] extends [T]
  ? [T] extends [z.output<S>]
    ? true
    : 'schema claims fields the type lacks'
  : 'schema misses fields of the type';
const checks: true[] = [
  true as Same<typeof userView, UserView>,
  true as Same<typeof projectView, ProjectView>,
  true as Same<typeof memberView, MemberView>,
  true as Same<typeof specView, SpecView>,
  true as Same<typeof specSummary, SpecSummary>,
  true as Same<typeof revisionSummary, RevisionSummary>,
  true as Same<typeof specDiff, SpecDiff>,
  true as Same<typeof decisionView, DecisionView>,
  true as Same<typeof decisionSummary, DecisionSummary>,
  true as Same<typeof requirementTrace, RequirementTrace>,
  true as Same<typeof decisionTrace, DecisionTrace>,
  true as Same<typeof specTrace, SpecTrace>,
  true as Same<typeof searchHit, SearchHit>,
  true as Same<typeof externalRefView, ExternalRefView>,
  true as Same<typeof reviewView, ReviewView>,
  true as Same<typeof myReviewItem, MyReviewItem>,
  true as Same<typeof inboxItem, InboxItem>,
  true as Same<typeof inboxView, InboxView>,
  true as Same<typeof inboxCount, InboxCount>,
  true as Same<typeof commentView, CommentView>,
  true as Same<typeof commentThreadView, CommentThreadView>,
  true as Same<typeof questionView, QuestionView>,
  true as Same<typeof auditEntryView, AuditEntryView>,
  true as Same<typeof auditPage, AuditPage>,
  true as Same<typeof taskSummary, TaskSummary>,
  true as Same<typeof taskView, TaskView>,
  true as Same<typeof planSummary, PlanSummary>,
  true as Same<typeof planView, PlanView>,
  true as Same<typeof coverageView, CoverageView>,
  true as Same<typeof taskTraceView, TaskTraceView>,
  true as Same<typeof agentView, AgentView>,
  true as Same<typeof agentTokenView, AgentTokenView>,
  true as Same<typeof createdAgentToken, CreatedAgentToken>,
  true as Same<typeof agentScopeChange, AgentScopeChange>,
  true as Same<typeof meView, MeView>,
  true as Same<typeof contextBundle, ContextBundle>,
];
void checks;
