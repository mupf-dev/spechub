import { z } from 'zod';

/** Input schemas shared by REST, MCP and import (ADR-3). */
export const projectKeySchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]{1,15}$/, 'Key: 2–16 characters, A–Z and 0–9, starting with a letter');

export const createProjectSchema = z.object({
  key: projectKeySchema,
  name: z.string().trim().min(1).max(200),
  description: z.string().max(20000).default(''),
});

export const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(20000).optional(),
  requiredApprovals: z.number().int().min(1).max(10).optional(),
  authorMayApprove: z.boolean().optional(),
  approvalMode: z.enum(['team', 'solo']).optional(),
  chatDecisions: z
    .enum(['off', 'confirm', 'delegation'])
    .optional()
    .describe(
      'Decisions from a chat with an agent (REQ-1.29): off, confirm, delegation (solo only)',
    ),
  deviationApproval: z
    .enum(['maintainer', 'compliance_manager', 'both'])
    .optional()
    .describe(
      'Who approves compliance deviations (ADR-23): maintainer, compliance_manager or both (four eyes)',
    ),
  deviationReminderDays: z
    .number()
    .int()
    .min(1)
    .max(180)
    .optional()
    .describe('Days before a deviation deadline when the reminder event is emitted (default 14)'),
  defaultReviewers: z
    .array(z.uuid())
    .max(20)
    .optional()
    .describe(
      'User ids of human members (contributor+) added as reviewers when a review is requested without reviewers (REQ-1.32); [] clears',
    ),
});

/** Override of open points on an approval in solo mode (REQ-1.28, ADR-20). */
export const approvalOverrideSchema = z.object({
  reason: z.string().trim().max(2000).default(''),
});

export const roleSchema = z.enum(['admin', 'maintainer', 'contributor', 'reader']);

const text = z.string().max(100000);

export const criterionInputSchema = z.object({
  number: z.number().int().positive().optional(),
  text: z.string().trim().min(1, 'Acceptance criterion text is required').max(20000),
});

export const requirementInputSchema = z.object({
  number: z.number().int().positive().optional(),
  priority: z.enum(['must', 'should', 'could']),
  text: z.string().trim().min(1, 'Requirement text is required').max(20000),
  criteria: z.array(criterionInputSchema).max(100).default([]),
});

/** Strict: unknown top-level keys (e.g. criteria outside a requirement) are rejected, not dropped. */
export const specContentSchema = z.strictObject({
  context: text.default(''),
  goals: text.default(''),
  nonGoals: text.default(''),
  constraints: text.default(''),
  openQuestions: text.default(''),
  requirements: z.array(requirementInputSchema).max(500).default([]),
});

export const createSpecSchema = z.object({
  title: z.string().trim().min(1).max(300),
  owner: z.string().max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(30).default([]),
  content: specContentSchema.default({
    context: '',
    goals: '',
    nonGoals: '',
    constraints: '',
    openQuestions: '',
    requirements: [],
  }),
});

export const updateSpecMetaSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  owner: z.string().max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
});

// ---------------------------------------------------------------------------------------------
// Phase 2: decisions, links, search, external references

export const specKeySchema = z.string().regex(/^SPEC-[1-9]\d*$/, 'Spec key: SPEC-<n>');
export const requirementKeySchema = z
  .string()
  .regex(/^REQ-[1-9]\d*\.[1-9]\d*$/, 'Requirement key: REQ-<spec>.<n>');
export const decisionKeySchema = z.string().regex(/^ADR-[1-9]\d*$/, 'Decision key: ADR-<n>');

const singleLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !v.includes('\n'), 'Must be a single line');
/** Bullet list items may span lines but must not contain blank lines (Markdown round trip). */
const listItem = z
  .string()
  .trim()
  .min(1)
  .max(5000)
  .refine((v) => !/\n[ \t]*\n/.test(v), 'List items must not contain blank lines');

export const decisionOptionSchema = z.object({
  name: singleLine(300),
  description: text.default(''),
  pros: z.array(listItem).max(50).default([]),
  cons: z.array(listItem).max(50).default([]),
});

export const decisionLinksSchema = z.object({
  specs: z.array(specKeySchema).max(100).default([]),
  requirements: z.array(requirementKeySchema).max(500).default([]),
});

export const decisionInputSchema = z.strictObject({
  title: singleLine(300),
  scope: z.enum(['project', 'spec']).default('project'),
  context: text.default(''),
  options: z.array(decisionOptionSchema).max(50).default([]),
  decision: text.default(''),
  consequences: text.default(''),
  specs: z.array(specKeySchema).max(100).default([]),
  requirements: z.array(requirementKeySchema).max(500).default([]),
  originTask: z.string().trim().min(1).max(200).nullable().optional(),
});

export const externalRefInputSchema = z.object({
  system: singleLine(100),
  type: singleLine(100),
  url: z
    .string()
    .trim()
    .max(2000)
    .refine((v) => {
      try {
        const u = new URL(v);
        return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname !== '';
      } catch {
        return false;
      }
    }, 'URL must be an absolute http(s) URL'),
  externalId: z.string().trim().min(1).max(200).nullable().optional(),
});

/** `criterion` and `plan` hits only come from exact key matches (UX B5). */
export const searchTypeSchema = z.enum([
  'spec',
  'decision',
  'requirement',
  'task',
  'criterion',
  'plan',
  'control',
]);

// ---------------------------------------------------------------------------------------------
// Phase 3: reviews, comments, questions, audit

export const sectionKeySchema = z.enum([
  'context',
  'goals',
  'nonGoals',
  'constraints',
  'openQuestions',
]);
export const criterionKeySchema = z
  .string()
  .regex(/^AC-[1-9]\d*\.[1-9]\d*\.[1-9]\d*$/, 'Criterion key: AC-<spec>.<req>.<n>');

/** Anchor of a comment or question: a section, a requirement or an acceptance criterion. */
export const anchorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('section'), key: sectionKeySchema }),
  z.object({ kind: z.literal('requirement'), key: requirementKeySchema }),
  z.object({ kind: z.literal('criterion'), key: criterionKeySchema }),
]);

export const taskKeySchema = z.string().regex(/^TASK-[1-9]\d*$/, 'Task key: TASK-<n>');

export const reviewersSchema = z.array(z.uuid()).min(1).max(20);

const markdownBody = z.string().trim().min(1, 'Text is required').max(20000);

export const commentInputSchema = z.object({
  anchor: anchorSchema
    .optional()
    .describe('Required for a new thread; a reply inherits the anchor of its thread'),
  body: markdownBody,
  parentId: z.uuid().nullable().optional(),
});

export const commentEditSchema = z.object({ body: markdownBody });

export const questionInputSchema = z.object({
  text: markdownBody,
  blocking: z.boolean().default(false),
});

export const questionTargetSchema = z.union([
  z.object({ spec: specKeySchema, anchor: anchorSchema.nullable().optional() }),
  z.object({ task: taskKeySchema }),
]);

export const answerInputSchema = z.object({ answer: markdownBody });

export const auditFilterSchema = z.object({
  actorKind: z.enum(['human', 'agent', 'system']).optional(),
  actorId: z.uuid().optional(),
  action: z.string().trim().min(1).max(100).optional().describe('Action prefix, e.g. "spec."'),
  objectType: z.string().trim().min(1).max(50).optional(),
  objectId: z.string().trim().min(1).max(300).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

// ---------------------------------------------------------------------------------------------
// Phase 4: plans, tasks, evidence, coverage

/** Absolute http(s) URL (evidence; AC-1.10.2). */
const httpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname !== '';
    } catch {
      return false;
    }
  }, 'URL must be an absolute http(s) URL');

export const planKeySchema = z.string().regex(/^PLAN-[1-9]\d*$/, 'Plan key: PLAN-<n>');
export const taskStatusSchema = z.enum(['todo', 'in_progress', 'blocked', 'in_review', 'done']);
export const evidenceTypeSchema = z.enum(['pr', 'commit', 'test_run', 'other']);

export const createPlanSchema = z.strictObject({
  spec: specKeySchema,
  revision: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Approved revision to plan against (default: latest approved)'),
  title: singleLine(300),
  approach: text.default(''),
});

export const updatePlanSchema = z.strictObject({
  title: singleLine(300).optional(),
  approach: text.optional(),
});

const requirementLinks = z.array(requirementKeySchema).max(200);
const criterionLinks = z.array(criterionKeySchema).max(500);
const taskLinks = z.array(taskKeySchema).max(100);

export const taskInputSchema = z.strictObject({
  title: singleLine(300),
  description: text.default(''),
  requirements: requirementLinks.default([]),
  criteria: criterionLinks.default([]),
  dependsOn: taskLinks.default([]),
});

export const assigneeInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), userId: z.uuid() }),
  z.object({
    kind: z.literal('agent'),
    agentId: z.uuid(),
    label: singleLine(200).optional().describe('Display name of the agent'),
  }),
]);

export const updateTaskSchema = z.strictObject({
  title: singleLine(300).optional(),
  description: text.optional(),
  requirements: requirementLinks.optional(),
  criteria: criterionLinks.optional(),
  dependsOn: taskLinks.optional(),
  status: taskStatusSchema.optional(),
  notes: text.optional(),
  assignee: assigneeInputSchema.nullable().optional(),
  force: z.boolean().optional().describe('Maintainer+: mark done without evidence (audited)'),
});

export const evidenceInputSchema = z.strictObject({
  type: evidenceTypeSchema,
  url: httpUrl,
  label: singleLine(300).nullable().optional(),
});

// ---------------------------------------------------------------------------------------------
// Phase 5: agents, scopes, tokens, context bundle

export const agentScopeSchema = z.enum(['read', 'propose']);

export const createAgentSchema = z.strictObject({
  name: singleLine(100),
  description: z.string().max(2000).default(''),
  project: projectKeySchema
    .optional()
    .describe('Project the agent gets a scope in (required unless you are a workspace admin)'),
  scope: agentScopeSchema.optional().describe('Scope in `project` (default: read)'),
});

export const updateAgentSchema = z.strictObject({
  name: singleLine(100).optional(),
  description: z.string().max(2000).optional(),
  disabled: z
    .boolean()
    .optional()
    .describe('true disables the agent (all tokens stop working), false re-enables it'),
});

export const setAgentScopeSchema = z.strictObject({ scope: agentScopeSchema });

/** Maximum token lifetime in days (ADR-6). */
export const MAX_TOKEN_DAYS = 365;

export const createTokenSchema = z
  .strictObject({
    name: singleLine(100),
    expiresInDays: z
      .number()
      .int()
      .min(1)
      .max(MAX_TOKEN_DAYS)
      .optional()
      .describe('Lifetime in days (1–365); give this or expiresAt'),
    expiresAt: z.iso
      .datetime({ offset: true })
      .optional()
      .describe('Expiry as ISO timestamp, at most 365 days ahead; give this or expiresInDays'),
  })
  .refine((v) => (v.expiresInDays === undefined) !== (v.expiresAt === undefined), {
    message: 'Give exactly one of expiresInDays or expiresAt (an expiry is mandatory).',
    path: ['expiresInDays'],
  });

/** Target of a context bundle: a task, or a spec (default: latest approved revision). */
export const contextTargetSchema = z.union([
  z.strictObject({ task: taskKeySchema }),
  z.strictObject({ spec: specKeySchema, revision: z.number().int().positive().optional() }),
]);

/**
 * Targeted edits for a spec change proposal (MCP `propose_spec_change`, REST create draft).
 * Applied in order to the content of the latest approved revision.
 */
const editText = z.string().trim().min(1).max(20000);
const prioritySchema = z.enum(['must', 'should', 'could']);
export const specEditSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('set_section'),
    section: sectionKeySchema,
    text: text.describe('New Markdown text of the section (replaces it; empty clears it)'),
  }),
  z.strictObject({
    op: z.literal('add_requirement'),
    priority: prioritySchema,
    text: editText,
    criteria: z.array(editText).max(100).default([]).describe('Acceptance criterion texts'),
  }),
  z.strictObject({
    op: z.literal('update_requirement'),
    key: requirementKeySchema,
    priority: prioritySchema.optional(),
    text: editText.optional(),
  }),
  z.strictObject({ op: z.literal('remove_requirement'), key: requirementKeySchema }),
  z.strictObject({
    op: z.literal('add_criterion'),
    requirement: requirementKeySchema,
    text: editText,
  }),
  z.strictObject({ op: z.literal('update_criterion'), key: criterionKeySchema, text: editText }),
  z.strictObject({ op: z.literal('remove_criterion'), key: criterionKeySchema }),
]);
export const specEditsSchema = z.array(specEditSchema).min(1).max(200);

// ---------------------------------------------------------------------------------------------
// Chat decisions and mandates (REQ-1.29, ADR-21)

export const CHAT_DECISION_ACTIONS = [
  'approve_revision',
  'accept_decision',
  'reject_decision',
  'resolve_thread',
  'answer_question',
  'deviation.approve',
] as const;
export const chatDecisionActionSchema = z.enum(CHAT_DECISION_ACTIONS);
export const MAX_MANDATE_DAYS = 30;

export const chatDecisionTargetSchema = z
  .strictObject({
    spec: specKeySchema.optional().describe('approve_revision: spec key, e.g. "SPEC-1"'),
    revision: z.number().int().positive().optional().describe('approve_revision: revision number'),
    decision: decisionKeySchema
      .optional()
      .describe('accept_decision / reject_decision: decision key, e.g. "ADR-3"'),
    thread: z.uuid().optional().describe('resolve_thread: comment thread id'),
    question: z.uuid().optional().describe('answer_question: question id'),
    catalog: z
      .string()
      .regex(/^[A-Z][A-Z0-9]{1,11}$/)
      .optional()
      .describe('deviation.approve: catalog key'),
    control: z.string().min(1).max(100).optional().describe('deviation.approve: control ID'),
  })
  .describe('What the human decided on; the fields depend on the action');

export const chatDecisionPayloadSchema = z
  .strictObject({
    overrideReason: z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .optional()
      .describe('approve_revision in solo mode: the reason of the human to override open points'),
    supersedes: decisionKeySchema
      .optional()
      .describe('accept_decision: accepted decision that this one supersedes'),
    reason: z.string().trim().max(5000).optional().describe('reject_decision: rejection reason'),
    answer: z.string().trim().min(1).max(20000).optional().describe('answer_question: the answer'),
  })
  .describe('Details of the decision as stated by the human');

export const recordChatDecisionSchema = z
  .strictObject({
    humanUserId: z.uuid().optional().describe('User id of the human who decided'),
    humanEmail: z.email().max(320).optional().describe('E-mail of the human (instead of the id)'),
    action: chatDecisionActionSchema,
    target: chatDecisionTargetSchema,
    payload: chatDecisionPayloadSchema.optional(),
    quote: z
      .string()
      .trim()
      .min(1, 'The statement of the human is required')
      .max(4000)
      .describe('The words of the human from the conversation, verbatim'),
  })
  .refine((v) => (v.humanUserId === undefined) !== (v.humanEmail === undefined), {
    message: 'Give exactly one of humanUserId or humanEmail.',
    path: ['humanUserId'],
  });

export const chatDecisionFilterSchema = z.object({
  status: z.enum(['pending', 'confirmed', 'discarded', 'applied']).optional(),
  project: projectKeySchema.optional(),
  all: z.boolean().optional(),
});

export const batchConfirmSchema = z.strictObject({
  ids: z.array(z.uuid()).min(1).max(100).describe('Ids of pending chat decisions'),
});

export const grantMandateSchema = z
  .strictObject({
    agentId: z.uuid(),
    actions: z.array(chatDecisionActionSchema).min(1).max(CHAT_DECISION_ACTIONS.length),
    expiresInDays: z
      .number()
      .int()
      .min(1)
      .max(MAX_MANDATE_DAYS)
      .optional()
      .describe('Lifetime in days (1–30); give this or expiresAt'),
    expiresAt: z.iso
      .datetime({ offset: true })
      .optional()
      .describe('Expiry as ISO timestamp, at most 30 days ahead; give this or expiresInDays'),
  })
  .refine((v) => (v.expiresInDays === undefined) !== (v.expiresAt === undefined), {
    message: 'Give exactly one of expiresInDays or expiresAt (an expiry is mandatory).',
    path: ['expiresInDays'],
  });
