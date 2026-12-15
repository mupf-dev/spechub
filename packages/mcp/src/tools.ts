import { McpServer } from '@modelcontextprotocol/server';
import {
  addTaskEvidence,
  agentCatalogScopes,
  anchorSchema,
  catalogEditsSchema,
  catalogItemIdSchema,
  catalogKeySchema,
  CHAT_DECISION_ACTIONS,
  askQuestion,
  chatDecisionPayloadSchema,
  chatDecisionsModeFor,
  chatDecisionTargetSchema,
  claimTask,
  createDraft,
  createSpec,
  createSpecSchema,
  decisionInputSchema,
  decisionKeySchema,
  diffCatalogRevisions,
  DomainError,
  evidenceInputSchema,
  getCatalogRevision,
  getContextBundle,
  getControl,
  getDecision,
  getMe,
  getSpec,
  getTask,
  listDecisions,
  listProjects,
  listQuestions,
  listTasks,
  loadWorkspace,
  projectKeySchema,
  proposeCatalogChange,
  proposeDecision,
  recordCatalogChatDecision,
  recordChatDecision,
  requestReview,
  requirementKeySchema,
  reviewersSchema,
  search,
  searchTypeSchema,
  specContentSchema,
  specEditsSchema,
  specKeySchema,
  submitCatalogRevision,
  submitRevision,
  taskKeySchema,
  taskStatusSchema,
  updateTask,
  workspaceIdOf,
  type AgentActor,
  type CatalogRevisionSelector,
  type CatalogRevisionView,
  type RecordCatalogChatDecisionInput,
  type RecordChatDecisionInput,
  type ChatDecisionsMode,
  type Db,
  type ServiceContext,
  type SpecView,
  type TaskStatus,
} from '@spechub/core';
import { z } from 'zod';

/**
 * MCP tools (REQ-1.20, ADR-11). Tools are cut for agent workflows, not 1:1 REST endpoints;
 * every tool calls the same core services as REST with the agent actor resolved from the
 * bearer token, so permissions, validation and audit are identical. There are deliberately no
 * approve/accept tools: approvals are human-only (ADR-8). A decision the human explicitly took
 * in the conversation can be recorded with record_human_decision (REQ-1.29, ADR-21); it stays
 * the human's decision.
 */

export type ToolLog = (entry: {
  tool: string;
  ok: boolean;
  code?: string | undefined;
  durationMs: number;
}) => void;

type ToolResult = {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
};

export const TOOL_NAMES = [
  'list_projects',
  'search',
  'list_controls',
  'get_control',
  'propose_catalog_change',
  'get_spec',
  'list_decisions',
  'get_decision',
  'get_context_bundle',
  'list_tasks',
  'claim_task',
  'update_task',
  'add_task_evidence',
  'propose_decision',
  'propose_spec_change',
  'ask_question',
  'list_open_questions',
  'request_review',
  'record_human_decision',
] as const;

const json = (value: unknown) => JSON.stringify(value, null, 2);
const text = (...parts: string[]): ToolResult => ({
  content: parts.map((t) => ({ type: 'text' as const, text: t })),
});

/** Maps an error to a tool error with code, message and hint (ADR-16). */
export function toolError(e: unknown): ToolResult & { code: string } {
  const body =
    e instanceof DomainError
      ? {
          code: e.code,
          message: e.message,
          hint: e.hint ?? defaultHint(e.code),
          ...(e.details !== undefined && { details: e.details }),
        }
      : {
          code: 'INTERNAL',
          message: 'Internal error.',
          hint: 'Retry later. If it persists, ask a human to check the MCP server logs.',
        };
  return {
    content: [{ type: 'text', text: json({ error: body }) }],
    isError: true,
    code: body.code,
  };
}

function defaultHint(code: string): string {
  switch (code) {
    case 'NOT_FOUND':
      return 'Check the key. Use list_projects, search, list_tasks or list_decisions to find valid keys.';
    case 'VALIDATION_FAILED':
      return 'Fix the input as described in the message and call the tool again.';
    case 'VERSION_MISMATCH':
      return 'Somebody changed the object. Read it again and retry with the current version.';
    case 'FORBIDDEN':
    case 'SCOPE_INSUFFICIENT':
      return 'Your token does not allow this. Ask a project admin, or ask a question instead.';
    case 'INVALID_TRANSITION':
      return 'The object is not in a state that allows this; read it again and pick a valid next step.';
    default:
      return 'Read the current state and decide on the next step; ask a question if unsure.';
  }
}

const NOT_APPROVED = (s: SpecView) =>
  `⚠ NOT APPROVED: ${s.key} revision ${s.revision.number} has status "${s.revision.status}". ` +
  `Do not implement against it; the binding content is the latest approved revision` +
  (s.latestApprovedRevision === null ? ' (none yet).' : ` (revision ${s.latestApprovedRevision}).`);

const project = projectKeySchema.describe('Project key, e.g. "SHOP" (see list_projects)');
const expectedVersion = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    'Version you last read (optimistic locking). If omitted, the current version is used and concurrent changes are not detected.',
  );
const catalog = catalogKeySchema.describe(
  'Catalog key, e.g. "NIST" (control search hits carry it: search with types ["control"])',
);
const catalogRevision = z
  .number()
  .int()
  .positive()
  .optional()
  .describe('Explicit catalog revision number (may be a draft; marked NOT APPROVED)');
const includeCatalogDrafts = z
  .boolean()
  .optional()
  .describe('true: use the newest revision even if it is a draft or in review');
const catalogSelector = (a: {
  revision?: number | undefined;
  include_drafts?: boolean | undefined;
}): CatalogRevisionSelector =>
  a.revision !== undefined ? a.revision : a.include_drafts ? 'latest' : 'approved';
const catalogNotApproved = (r: CatalogRevisionView) =>
  `⚠ NOT APPROVED: ${r.catalog} revision ${r.number} has status "${r.status}". It is not binding; the binding content is the latest approved revision.`;

/** Builds a fresh MCP server for one request, bound to the authenticated agent. */
export function buildMcpServer(db: Db, actor: AgentActor, log: ToolLog, requestId?: string) {
  const ctx: ServiceContext = { db, actor, requestId };
  const server = new McpServer(
    { name: 'spechub', version: '0.1.0' },
    {
      instructions:
        'SpecHub is the binding source of specs, decisions, plans, tasks and compliance catalogs. Start a task with get_context_bundle. Agents propose (decisions, spec changes, catalog changes, questions) and work on tasks; approvals and accepting decisions are done by humans only.',
    },
  );

  const tool = <S extends z.ZodObject>(
    name: (typeof TOOL_NAMES)[number],
    config: { title: string; description: string; inputSchema: S; readOnly: boolean },
    run: (args: z.output<S>) => Promise<ToolResult>,
  ) => {
    server.registerTool(
      name,
      {
        title: config.title,
        description: config.description,
        inputSchema: config.inputSchema,
        annotations: {
          readOnlyHint: config.readOnly,
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      (async (args: z.output<S>) => {
        const started = Date.now();
        try {
          const r = await run(args);
          log({ tool: name, ok: true, durationMs: Date.now() - started });
          return r;
        } catch (e) {
          const err = toolError(e);
          log({ tool: name, ok: false, code: err.code, durationMs: Date.now() - started });
          return { content: err.content, isError: true };
        }
      }) as never,
    );
  };

  tool(
    'list_projects',
    {
      title: 'List projects',
      readOnly: true,
      description:
        'Lists the projects this agent token can access, with your scope (read or propose) per project. Use it first to find project keys. Does NOT list specs, tasks or members; use search or list_tasks for that.',
      inputSchema: z.object({}),
    },
    async () => {
      const [projects, me] = await Promise.all([listProjects(ctx), getMe(ctx)]);
      const scopes = new Map(
        me.kind === 'agent' ? me.scopes.map((s) => [s.project, s.scope] as const) : [],
      );
      return text(
        json(
          projects.map((p) => ({
            key: p.key,
            name: p.name,
            description: p.description,
            approvalMode: p.approvalMode,
            myScope: scopes.get(p.key) ?? null,
          })),
        ),
      );
    },
  );

  tool(
    'search',
    {
      title: 'Full-text search',
      readOnly: true,
      description:
        'Full-text search over specs, requirements, decisions and tasks (all accessible projects, or one). Use it to find keys when you only know a topic. Returns keys, titles and snippets only; it does NOT return full content: follow up with get_spec, get_decision or get_context_bundle.',
      inputSchema: z.object({
        query: z.string().min(1).max(500).describe('Search words; the last word matches as prefix'),
        project: project.optional().describe('Limit to one project (default: all you can read)'),
        types: z.array(searchTypeSchema).max(4).optional().describe('Default: all types'),
        limit: z.number().int().min(1).max(100).optional().describe('Default 20'),
      }),
    },
    async (a) => {
      const hits = await search(ctx, a.project ?? null, a.query, {
        ...(a.types && { types: a.types }),
        ...(a.limit !== undefined && { limit: a.limit }),
      });
      return text(json(hits));
    },
  );

  tool(
    'list_controls',
    {
      title: 'List the controls of a catalog',
      readOnly: true,
      description: [
        'Lists the controls of a compliance catalog revision (e.g. NIST SP 800-53, BSI IT-Grundschutz) as an outline: id, label, title, group, parent control, withdrawn, plus the groups. By default the LATEST APPROVED revision, which is the binding one; drafts only with `revision` or `include_drafts: true`, then marked NOT APPROVED.',
        'Use it to find control IDs (or search with types ["control"]), then read a control with get_control. Needs a catalog scope (read or propose) granted by a compliance manager.',
        'It does NOT return control text (statement, guidance: use get_control), withdrawn controls (unless include_withdrawn) or project mappings, and it changes nothing.',
      ].join('\n'),
      inputSchema: z.object({
        catalog,
        revision: catalogRevision,
        include_drafts: includeCatalogDrafts,
        group: catalogItemIdSchema
          .optional()
          .describe('Only controls in this group and its sub-groups'),
        include_withdrawn: z.boolean().optional().describe('Default false'),
        offset: z.number().int().min(0).optional().describe('Skip this many controls (default 0)'),
        limit: z.number().int().min(1).max(2000).optional().describe('Default 500'),
      }),
    },
    async (a) => {
      const r = await getCatalogRevision(ctx, a.catalog, catalogSelector(a));
      let controls = r.controls;
      if (a.group !== undefined) {
        if (!r.groups.some((g) => g.id === a.group)) {
          throw new DomainError(
            'NOT_FOUND',
            `Group ${a.group} not found in ${a.catalog} revision ${r.number}`,
            { hint: 'Group IDs are case-sensitive; call list_controls without group to see them.' },
          );
        }
        const inGroup = new Set([a.group]);
        for (let grew = true; grew;) {
          grew = false;
          for (const g of r.groups) {
            if (g.parentId !== null && inGroup.has(g.parentId) && !inGroup.has(g.id)) {
              inGroup.add(g.id);
              grew = true;
            }
          }
        }
        controls = controls.filter((x) => x.groupId !== null && inGroup.has(x.groupId));
      }
      if (!a.include_withdrawn) controls = controls.filter((x) => !x.withdrawn);
      const offset = a.offset ?? 0;
      const page = controls.slice(offset, offset + (a.limit ?? 500));
      const approved = r.status === 'approved';
      const body = json({
        catalog: r.catalog,
        revision: r.number,
        status: r.status,
        approved,
        ...(!approved && { warning: catalogNotApproved(r) }),
        groups: r.groups.map((g) => ({ id: g.id, parentId: g.parentId, title: g.title })),
        total: controls.length,
        offset,
        nextOffset: offset + page.length < controls.length ? offset + page.length : null,
        controls: page.map((x) => ({
          id: x.id,
          label: x.label,
          title: x.title,
          groupId: x.groupId,
          parentControlId: x.parentControlId,
          class: x.class,
          withdrawn: x.withdrawn,
        })),
      });
      return approved ? text(body) : text(catalogNotApproved(r), body);
    },
  );

  tool(
    'get_control',
    {
      title: 'Get a catalog control',
      readOnly: true,
      description: [
        'Returns one control of a compliance catalog with its text (statement, guidance), props, links, group path, parent and sub-controls, plus the catalog revision and the source with publisher, edition and LICENCE (respect it when quoting). By default from the LATEST APPROVED revision; drafts only with `revision` or `include_drafts: true`, then marked NOT APPROVED.',
        'Use it before proposing a catalog change or when a task refers to a control. Needs a catalog scope (read or propose).',
        'It does NOT change the control (use propose_catalog_change) and does not show project applicability or mappings.',
      ].join('\n'),
      inputSchema: z.object({
        catalog,
        control: catalogItemIdSchema.describe(
          'Control ID, case-sensitive, e.g. "ac-2.1" or "A.8.24"',
        ),
        revision: catalogRevision,
        include_drafts: includeCatalogDrafts,
      }),
    },
    async (a) => {
      const c = await getControl(ctx, a.catalog, a.control, { revision: catalogSelector(a) });
      const approved = c.revisionStatus === 'approved';
      const warning = `⚠ NOT APPROVED: ${c.catalog} revision ${c.revision} has status "${c.revisionStatus}". This control text is not binding; the binding text is in the latest approved revision.`;
      const body = json({ approved, ...(!approved && { warning }), ...c });
      return approved ? text(body) : text(warning, body);
    },
  );

  tool(
    'propose_catalog_change',
    {
      title: 'Propose a catalog change',
      readOnly: false,
      description: [
        'Creates a NEW DRAFT revision of a compliance catalog based on its latest approved revision, with your control and group edits applied. It never modifies an approved revision and does NOT submit or approve anything: call request_review with {catalog, revision} afterwards; a compliance manager reviews and approves it. Needs catalog scope "propose".',
        '`note` explains why (shown to the reviewers). `edits` is a list applied in order:',
        '{op:"update_control", id, title?, statement?, guidance?, label?, class?, props?, links?, withdrawn?, altId?};',
        '{op:"add_control", id, title, groupId? | parentControlId?, statement?, guidance?, label?, class?, props?, links?, withdrawn?, altId?};',
        '{op:"remove_control", id} (only without sub-controls; prefer withdrawn: true in published catalogs); {op:"move_control", id, groupId? | parentControlId?, before?};',
        '{op:"add_group", id, title, parentId?, class?}; {op:"update_group", id, title?, class?}; {op:"remove_group", id} (only empty groups);',
        '{op:"set_metadata", title?, version?, published?, lastModified?}.',
      ].join('\n'),
      inputSchema: z.object({
        catalog,
        edits: catalogEditsSchema.describe('Targeted edits, applied in order'),
        note: z
          .string()
          .trim()
          .min(1)
          .max(5000)
          .describe('Why the change is proposed (shown to the reviewers)'),
        basedOn: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            'The approved revision you read (default: the latest approved); BASE_OUTDATED if it is no longer the latest',
          ),
      }),
    },
    async (a) => {
      const r = await proposeCatalogChange(ctx, a.catalog, {
        edits: a.edits,
        note: a.note,
        ...(a.basedOn !== undefined && { basedOn: a.basedOn }),
      });
      const { groups: _g, controls: _c, ...summary } = r;
      const changes =
        r.basedOn === null ? null : await diffCatalogRevisions(ctx, a.catalog, r.basedOn, r.number);
      const base =
        r.basedOn === null ? '' : `, based on approved revision ${r.basedOn} (unchanged)`;
      return text(
        `Created ${r.catalog} revision ${r.number} as DRAFT (NOT APPROVED)${base}. Next step: request_review with catalog "${r.catalog}", revision ${r.number} and expectedVersion ${r.version}; a compliance manager approves it.`,
        json({ revision: summary, changes }),
      );
    },
  );

  tool(
    'get_spec',
    {
      title: 'Get a spec',
      readOnly: true,
      description:
        'Returns a spec with its requirements (REQ-…) and acceptance criteria (AC-…). By default the LATEST APPROVED revision, which is the binding one. Drafts and revisions in review are returned only if you pass `revision` or `include_drafts: true`, and are then clearly marked NOT APPROVED – never implement against them. Does NOT include decisions, tasks or questions; use get_context_bundle for a complete working context.',
      inputSchema: z.object({
        project,
        spec: specKeySchema.describe('Spec key, e.g. "SPEC-1"'),
        revision: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Explicit revision number (may be a draft; marked NOT APPROVED)'),
        include_drafts: z
          .boolean()
          .optional()
          .describe('true: return the newest revision even if it is a draft or in review'),
      }),
    },
    async (a) => {
      const selector =
        a.revision !== undefined ? a.revision : a.include_drafts ? 'latest' : 'approved';
      const s = await getSpec(ctx, a.project, a.spec, { revision: selector });
      if (selector === 'approved' && s.revision.status !== 'approved') {
        throw new DomainError('NOT_FOUND', `${a.spec} has no approved revision yet.`, {
          hint: 'Pass include_drafts: true to read the draft (NOT APPROVED), or ask a question / wait for a human to approve it.',
        });
      }
      const approved = s.revision.status === 'approved';
      const body = json({ approved, ...(!approved && { warning: NOT_APPROVED(s) }), spec: s });
      return approved ? text(body) : text(NOT_APPROVED(s), body);
    },
  );

  tool(
    'list_decisions',
    {
      title: 'List decisions (ADRs)',
      readOnly: true,
      description:
        'Lists decisions (ADR-…) of a project with status, scope and links, optionally filtered by status, spec or requirement. Use it to check what has been decided before proposing something. Returns summaries only, NOT the full text (use get_decision). Only `accepted` decisions are binding.',
      inputSchema: z.object({
        project,
        status: z
          .array(z.enum(['proposed', 'accepted', 'rejected', 'superseded']))
          .optional()
          .describe('Default: all statuses'),
        spec: specKeySchema.optional(),
        requirement: requirementKeySchema.optional(),
      }),
    },
    async (a) =>
      text(
        json(
          await listDecisions(ctx, a.project, {
            ...(a.status && { status: a.status }),
            ...(a.spec && { spec: a.spec }),
            ...(a.requirement && { requirement: a.requirement }),
          }),
        ),
      ),
  );

  tool(
    'get_decision',
    {
      title: 'Get a decision (ADR)',
      readOnly: true,
      description:
        'Returns one decision with context, options, decision text, consequences, status, origin and links. Use it to read a decision referenced in a spec, task or bundle. It does NOT accept or change decisions (accepting is human-only).',
      inputSchema: z.object({ project, decision: decisionKeySchema.describe('e.g. "ADR-3"') }),
    },
    async (a) => text(json(await getDecision(ctx, a.project, a.decision))),
  );

  tool(
    'get_context_bundle',
    {
      title: 'Get the context bundle',
      readOnly: true,
      description:
        'THE tool to call before working on a task: returns one Markdown document with the task, its linked requirements and acceptance criteria verbatim (from the approved revision), relevant spec sections, accepted decisions, answered questions and references, plus a STALE warning if the spec changed. Give either `task` or `spec` (optionally `revision`). It does NOT claim the task or change anything.',
      inputSchema: z.object({
        project,
        task: taskKeySchema.optional().describe('Task key, e.g. "TASK-4"'),
        spec: specKeySchema.optional().describe('Spec key (instead of task)'),
        revision: z
          .number()
          .int()
          .positive()
          .optional()
          .describe('Only with spec: explicit revision (drafts are marked NOT APPROVED)'),
      }),
    },
    async (a) => {
      if ((a.task === undefined) === (a.spec === undefined)) {
        throw new DomainError('VALIDATION_FAILED', 'Give exactly one of task or spec.', {
          hint: 'Pass task: "TASK-n" for a task bundle or spec: "SPEC-n" for a spec bundle.',
        });
      }
      const target =
        a.task !== undefined
          ? { task: a.task }
          : { spec: a.spec!, ...(a.revision !== undefined && { revision: a.revision }) };
      const b = await getContextBundle(ctx, a.project, target);
      return text(b.markdown);
    },
  );

  tool(
    'list_tasks',
    {
      title: 'List tasks',
      readOnly: true,
      description:
        'Lists tasks of a project. Default: tasks assigned to you or unassigned that are not done – i.e. what you can work on. Use `assignee: "any"` or `status` to widen the list. Returns summaries (key, status, assignee, stale flag, links); use get_context_bundle for the details. It does NOT claim or change tasks.',
      inputSchema: z.object({
        project,
        assignee: z
          .enum(['me_or_unassigned', 'me', 'any'])
          .optional()
          .describe('Default: me_or_unassigned'),
        status: z.array(taskStatusSchema).optional().describe('Default: all except done'),
        spec: specKeySchema.optional(),
        plan: z.string().optional().describe('Plan key, e.g. "PLAN-1"'),
        stale: z.boolean().optional().describe('Only stale (true) or only current (false) tasks'),
      }),
    },
    async (a) => {
      const status: TaskStatus[] =
        a.status ?? (['todo', 'in_progress', 'blocked', 'in_review'] as TaskStatus[]);
      const mode = a.assignee ?? 'me_or_unassigned';
      const tasks = await listTasks(ctx, a.project, {
        status,
        ...(mode === 'me' && { assignee: 'me' }),
        ...(a.spec && { spec: a.spec }),
        ...(a.plan && { plan: a.plan }),
        ...(a.stale !== undefined && { stale: a.stale }),
      });
      const mine = (t: (typeof tasks)[number]) =>
        t.assignee === null || (t.assignee.kind === 'agent' && t.assignee.id === actor.agentId);
      return text(json(mode === 'me_or_unassigned' ? tasks.filter(mine) : tasks));
    },
  );

  tool(
    'claim_task',
    {
      title: 'Claim a task',
      readOnly: false,
      description:
        'Assigns an unassigned (or your own) task to you and sets it to in_progress. Call get_context_bundle first. Fails with a hint if the task belongs to someone else. It does NOT create, reassign or complete tasks.',
      inputSchema: z.object({ project, task: taskKeySchema, expectedVersion }),
    },
    async (a) => text(json(await claimTask(ctx, a.project, a.task, a.expectedVersion))),
  );

  tool(
    'update_task',
    {
      title: 'Update task status or notes',
      readOnly: false,
      description:
        'Changes the status and/or your notes of a task assigned to you (todo, in_progress, blocked, in_review). Set in_review when your work and evidence are in place; a human sets done. It does NOT change title, description, links or assignee and cannot mark a task done.',
      inputSchema: z.object({
        project,
        task: taskKeySchema,
        status: taskStatusSchema.optional(),
        notes: z.string().max(100000).optional().describe('Your notes (Markdown; replaces them)'),
        expectedVersion,
      }),
    },
    async (a) => {
      const version = a.expectedVersion ?? (await getTask(ctx, a.project, a.task)).version;
      const input = {
        ...(a.status !== undefined && { status: a.status }),
        ...(a.notes !== undefined && { notes: a.notes }),
      };
      return text(json(await updateTask(ctx, a.project, a.task, input, version)));
    },
  );

  tool(
    'add_task_evidence',
    {
      title: 'Attach evidence to a task',
      readOnly: false,
      description:
        'Attaches evidence (URL of a PR, commit, test run or other) to a task assigned to you. Use it before setting the task to in_review. It does NOT verify the URL or change the task status.',
      inputSchema: z.object({ project, task: taskKeySchema, ...evidenceInputSchema.shape }),
    },
    async ({ project: p, task, ...ev }) => text(json(await addTaskEvidence(ctx, p, task, ev))),
  );

  tool(
    'propose_decision',
    {
      title: 'Propose a decision (ADR)',
      readOnly: false,
      description:
        'Creates a decision in status "proposed" (origin: this agent, optionally the task it came from). Use it when your work needs an architecture or design choice that is not covered by an accepted decision. It does NOT accept the decision: a human must accept it before it becomes binding.',
      inputSchema: z.object({
        project,
        ...decisionInputSchema.shape,
        originTask: taskKeySchema
          .nullable()
          .optional()
          .describe('Task in which the decision came up'),
      }),
    },
    async ({ project: p, ...d }) => text(json(await proposeDecision(ctx, p, d))),
  );

  tool(
    'propose_spec_change',
    {
      title: 'Propose a spec change',
      readOnly: false,
      description: [
        'Creates a NEW DRAFT revision of a spec based on its latest approved revision. It never modifies an approved revision and does NOT submit or approve anything: call request_review afterwards so humans can review it.',
        'Give either `content` (the full new content: sections and requirements; keep `number` on requirements/criteria you keep, omit it for new ones) or `edits`, a list of targeted changes applied in order:',
        '{op:"set_section", section:"context"|"goals"|"nonGoals"|"constraints"|"openQuestions", text};',
        '{op:"add_requirement", priority:"must"|"should"|"could", text, criteria?:[text]};',
        '{op:"update_requirement", key:"REQ-n.m", priority?, text?}; {op:"remove_requirement", key};',
        '{op:"add_criterion", requirement:"REQ-n.m", text}; {op:"update_criterion", key:"AC-n.m.k", text}; {op:"remove_criterion", key}.',
        'Without `spec`, a new spec is created from `title` and `content` (revision 1, draft).',
      ].join('\n'),
      inputSchema: z.object({
        project,
        spec: specKeySchema.optional().describe('Spec to change (omit to create a new spec)'),
        title: createSpecSchema.shape.title.optional().describe('Only for a new spec'),
        content: specContentSchema.optional().describe('Full content of the draft'),
        edits: specEditsSchema.optional().describe('Targeted edits (instead of content)'),
      }),
    },
    async (a) => {
      let s: SpecView;
      if (a.spec === undefined) {
        if (a.title === undefined || a.edits !== undefined) {
          throw new DomainError('VALIDATION_FAILED', 'A new spec needs a title and content.', {
            hint: 'Pass spec: "SPEC-n" to change an existing spec (content or edits), or title and content to create a new one.',
          });
        }
        s = await createSpec(ctx, a.project, { title: a.title, content: a.content ?? {} });
      } else {
        if (a.title !== undefined) {
          throw new DomainError('VALIDATION_FAILED', 'title is only used for new specs.', {
            hint: 'Omit title when changing an existing spec; ask a human to rename it.',
          });
        }
        s = await createDraft(ctx, a.project, a.spec, {
          ...(a.content !== undefined && { content: a.content }),
          ...(a.edits !== undefined && { edits: a.edits }),
        });
      }
      return text(
        `Created ${s.key} revision ${s.revision.number} as DRAFT (NOT APPROVED). Next step: request_review with revision ${s.revision.number} and expectedVersion ${s.revision.version}.`,
        json(s),
      );
    },
  );

  tool(
    'ask_question',
    {
      title: 'Ask a question',
      readOnly: false,
      description:
        'Asks the humans a question on a spec (optionally anchored to a section, requirement or criterion) or on a task. Set blocking: true if the spec must not be approved before it is answered. Use it whenever the spec or decisions leave something unclear instead of guessing. It does NOT answer questions (humans answer).',
      inputSchema: z.object({
        project,
        spec: specKeySchema.optional(),
        task: taskKeySchema.optional(),
        anchor: anchorSchema
          .optional()
          .describe('Only with spec: {kind:"section"|"requirement"|"criterion", key}'),
        text: z.string().min(1).max(20000).describe('The question (Markdown)'),
        blocking: z.boolean().optional().describe('Default false'),
      }),
    },
    async (a) => {
      if ((a.spec === undefined) === (a.task === undefined)) {
        throw new DomainError('VALIDATION_FAILED', 'Give exactly one of spec or task.', {
          hint: 'Ask on spec: "SPEC-n" (optionally with anchor) or on task: "TASK-n".',
        });
      }
      if (a.task !== undefined && a.anchor !== undefined) {
        throw new DomainError('VALIDATION_FAILED', 'anchor is only allowed for spec questions.', {
          hint: 'Drop the anchor or ask on the spec instead.',
        });
      }
      const target =
        a.spec !== undefined
          ? { spec: a.spec, ...(a.anchor && { anchor: a.anchor }) }
          : { task: a.task! };
      return text(
        json(
          await askQuestion(ctx, a.project, target, {
            text: a.text,
            ...(a.blocking !== undefined && { blocking: a.blocking }),
          }),
        ),
      );
    },
  );

  tool(
    'list_open_questions',
    {
      title: 'List open questions',
      readOnly: true,
      description:
        'Lists open (unanswered) questions of a project, optionally for one spec or task or only blocking ones. Use it to avoid asking twice and to see what blocks an approval. Answered questions are part of get_context_bundle. It does NOT answer questions.',
      inputSchema: z.object({
        project,
        spec: specKeySchema.optional(),
        task: taskKeySchema.optional(),
        blocking: z.boolean().optional(),
      }),
    },
    async (a) =>
      text(
        json(
          await listQuestions(ctx, a.project, {
            status: 'open',
            ...(a.spec && { spec: a.spec }),
            ...(a.task && { task: a.task }),
            ...(a.blocking !== undefined && { blocking: a.blocking }),
          }),
        ),
      ),
  );

  tool(
    'request_review',
    {
      title: 'Request a review of a draft',
      readOnly: false,
      description:
        'Submits a draft revision for review. Spec drafts (from propose_spec_change): give project, spec and revision, optionally human reviewers (user ids); for a spec revision already in review it sets the reviewers. Catalog drafts (from propose_catalog_change, your own drafts only, catalog scope "propose"): give catalog and revision, without project and reviewers; compliance managers review them. This is the right way to get a spec or catalog revision approved. It does NOT approve anything: approval is done by humans (maintainers, compliance managers).',
      inputSchema: z.object({
        project: project.optional().describe('Project key (spec drafts only)'),
        spec: specKeySchema.optional().describe('Spec key (spec drafts; with project)'),
        catalog: catalogKeySchema
          .optional()
          .describe('Catalog key (catalog drafts; instead of spec)'),
        revision: z.number().int().positive(),
        reviewers: reviewersSchema
          .optional()
          .describe('User ids of human reviewers (spec drafts only)'),
        expectedVersion,
      }),
    },
    async (a) => {
      if (a.catalog !== undefined) {
        if (a.spec !== undefined || a.project !== undefined || a.reviewers !== undefined) {
          throw new DomainError(
            'VALIDATION_FAILED',
            'A catalog review takes catalog and revision only (no project, spec or reviewers).',
            {
              hint: 'Catalog revisions are workspace-level and reviewed by the compliance managers; drop project, spec and reviewers.',
            },
          );
        }
        const cur = await getCatalogRevision(ctx, a.catalog, a.revision, { content: false });
        if (cur.status === 'in_review') {
          throw new DomainError(
            'INVALID_TRANSITION',
            `${a.catalog} revision ${a.revision} is already in review.`,
            { hint: 'Wait for a compliance manager to approve or reject it.' },
          );
        }
        const r = await submitCatalogRevision(
          ctx,
          a.catalog,
          a.revision,
          a.expectedVersion ?? cur.version,
        );
        return text(
          `${r.catalog} revision ${r.number} is now in review. A compliance manager approves it.`,
          json(r),
        );
      }
      if (a.spec === undefined || a.project === undefined) {
        throw new DomainError('VALIDATION_FAILED', 'Give project and spec, or catalog.', {
          hint: 'Spec draft: project, spec and revision. Catalog draft: catalog and revision.',
        });
      }
      const current = await getSpec(ctx, a.project, a.spec, { revision: a.revision });
      if (current.revision.status === 'in_review') {
        if (!a.reviewers) {
          throw new DomainError(
            'INVALID_TRANSITION',
            `${a.spec} revision ${a.revision} is already in review.`,
            { hint: 'Wait for a human maintainer to approve it, or name reviewers.' },
          );
        }
        return text(json(await requestReview(ctx, a.project, a.spec, a.revision, a.reviewers)));
      }
      const s = await submitRevision(
        ctx,
        a.project,
        a.spec,
        a.revision,
        a.expectedVersion ?? current.revision.version,
        a.reviewers ? { reviewers: a.reviewers } : {},
      );
      return text(
        `${s.key} revision ${s.revision.number} is now in review. A human maintainer approves it.`,
        json(s),
      );
    },
  );

  tool(
    'record_human_decision',
    {
      title: 'Record a decision the human took in this conversation',
      readOnly: false,
      description: [
        'Records a decision that the HUMAN you are talking to EXPLICITLY took in this conversation: approve a spec revision, accept or reject a decision (ADR), resolve a comment thread, answer a question, or (compliance managers) approve a catalog revision. Use it ONLY when the human clearly said so (e.g. "ja, SPEC-3 Revision 2 abnehmen"); never infer, assume or suggest a decision, and never record your own opinion.',
        "`quote` must be the human's words from the conversation, VERBATIM (no paraphrase). Name the human with humanUserId or humanEmail.",
        'Mode `confirm` (default): the decision is stored as PENDING and takes effect only after the human confirms it in SpecHub ("Im Chat entschieden"); tell the human to do so. Mode `delegation` (solo mode): it takes effect at once if the human granted you an active mandate for this action; otherwise it is refused with a hint. Mode `off`: refused; the human must act in SpecHub. Project actions follow the project setting; catalog.approve follows the workspace setting for catalogs and needs catalog scope "propose".',
        "project: required for all actions except catalog.approve (workspace-level, omit project). target per action: approve_revision {spec, revision}; accept_decision / reject_decision {decision}; resolve_thread {thread}; answer_question {question}; catalog.approve {catalog, revision} (a catalog revision in review). payload: approve_revision / catalog.approve {overrideReason?} (solo mode, only if the human gave a reason to approve despite open points); accept_decision {supersedes?}; reject_decision {reason?}; answer_question {answer} (the human's answer).",
        'All gates still apply (open comments, blocking questions, base check, permissions of the human).',
      ].join('\n'),
      inputSchema: z.object({
        project: project.optional().describe('Project key (all actions except catalog.approve)'),
        humanUserId: z.uuid().optional().describe('User id of the human who decided'),
        humanEmail: z.email().optional().describe('E-mail of the human (instead of humanUserId)'),
        action: z.enum([...CHAT_DECISION_ACTIONS, 'catalog.approve']),
        target: chatDecisionTargetSchema.extend({
          revision: z
            .number()
            .int()
            .positive()
            .optional()
            .describe('approve_revision / catalog.approve: revision number'),
          catalog: catalogKeySchema.optional().describe('catalog.approve: catalog key'),
        }),
        payload: chatDecisionPayloadSchema.optional(),
        quote: z
          .string()
          .min(1)
          .max(4000)
          .describe("The human's statement from this conversation, verbatim"),
      }),
    },
    async ({ project: p, action, target, ...input }) => {
      let d;
      if (action === 'catalog.approve') {
        if (p !== undefined) {
          throw new DomainError(
            'VALIDATION_FAILED',
            'catalog.approve is workspace-level: omit project.',
            {
              hint: 'Call record_human_decision again without project, target {catalog, revision}.',
            },
          );
        }
        d = await recordCatalogChatDecision(ctx, {
          ...input,
          action,
          target,
        } as RecordCatalogChatDecisionInput);
      } else {
        if (p === undefined) {
          throw new DomainError('VALIDATION_FAILED', `project is required for ${action}.`, {
            hint: 'Pass the project key; only catalog.approve is recorded without project.',
          });
        }
        d = await recordChatDecision(ctx, p, {
          ...input,
          action,
          target,
        } as RecordChatDecisionInput);
      }
      const head =
        d.status === 'pending'
          ? `Recorded as PENDING chat decision ${d.id}: ${d.action} on ${d.targetLabel}. It has NO effect yet – ${d.human.displayName} must confirm it in SpecHub ("Im Chat entschieden").`
          : `Applied: ${d.action} on ${d.targetLabel} as ${d.human.displayName} under their mandate (recorded by you, chat decision ${d.id}).`;
      return text(head, json(d));
    },
  );

  // Errors the SDK produces before our handlers run (unknown tool, schema validation) get the
  // same shape as our tool errors: { error: { code, message, hint } } (ADR-16).
  server.server.use('tools/call', async (request, mcpCtx, next) => {
    const name = String((request.params as { name?: unknown } | undefined)?.name ?? '');
    if (!(TOOL_NAMES as readonly string[]).includes(name)) {
      log({ tool: name.slice(0, 64), ok: false, code: 'UNKNOWN_TOOL', durationMs: 0 });
      const args = (
        request.params as { arguments?: { project?: unknown; catalog?: unknown } } | undefined
      )?.arguments;
      const projectKey = typeof args?.project === 'string' ? args.project.slice(0, 64) : undefined;
      const catalogKey = typeof args?.catalog === 'string' ? args.catalog.slice(0, 64) : undefined;
      let mode: ChatDecisionsMode | null = null;
      if (HUMAN_ONLY_NAME.test(name)) {
        mode = CATALOG_NAME.test(name)
          ? await catalogChatDecisionsModeFor(ctx, catalogKey).catch(() => null)
          : await chatDecisionsModeFor(ctx, projectKey).catch(() => null);
      }
      return sdkToolError(
        'UNKNOWN_TOOL',
        `Unknown tool "${name.slice(0, 64)}".`,
        unknownToolHint(name, mode),
      );
    }
    const result = (await next(request, mcpCtx)) as ToolResult;
    const first = result.isError ? result.content?.[0]?.text : undefined;
    if (first !== undefined && !first.startsWith('{')) {
      // Plain-text error from the SDK: input validation (or an unexpected SDK failure).
      const invalid = /Input validation error|Invalid arguments/i.test(first);
      log({
        tool: name,
        ok: false,
        code: invalid ? 'VALIDATION_FAILED' : 'INTERNAL',
        durationMs: 0,
      });
      return invalid
        ? sdkToolError(
            'VALIDATION_FAILED',
            first.replace(/^Input validation error:\s*/i, '').slice(0, 2000),
            `Check the arguments against the input schema of ${name} (tools/list) and call it again.`,
          )
        : sdkToolError(
            'INTERNAL',
            'Internal error.',
            'Retry later. If it persists, ask a human to check the MCP server logs.',
          );
    }
    return result;
  });

  return server;
}

function sdkToolError(code: string, message: string, hint: string) {
  return {
    content: [{ type: 'text' as const, text: json({ error: { code, message, hint } }) }],
    isError: true,
  };
}

const HUMAN_ONLY_NAME = /approve|accept|reject|decide|resolve|answer/i;
const CATALOG_NAME = /catalog/i;
const DEVIATION_NAME = /deviation/i;

/**
 * Catalog chat-decision mode for MCP hints: the workspace setting `catalogChatDecisions` if the
 * agent has catalog scope `propose` (for the named catalog, or any catalog); otherwise null.
 */
async function catalogChatDecisionsModeFor(
  ctx: ServiceContext,
  catalogKey: string | undefined,
): Promise<ChatDecisionsMode | null> {
  if (ctx.actor.kind !== 'agent') return null;
  const scopes = (await agentCatalogScopes(ctx.db, [ctx.actor.agentId])).get(ctx.actor.agentId);
  const propose = (scopes ?? []).some(
    (s) =>
      s.scope === 'propose' &&
      (catalogKey === undefined || s.catalog === null || s.catalog === catalogKey),
  );
  if (!propose) return null;
  return (await loadWorkspace(ctx.db, await workspaceIdOf(ctx.db, ctx.actor)))
    .catalog_chat_decisions;
}

/**
 * Approve/accept attempts get the human-approval hint, plus record_human_decision when the
 * project (or, without a project argument, any project of the agent) accepts chat decisions;
 * catalog names point to request_review for catalogs and the workspace catalog setting,
 * deviation names to the humans who approve deviations; everything else the tool list.
 */
export function unknownToolHint(name: string, mode: ChatDecisionsMode | null = null): string {
  if (HUMAN_ONLY_NAME.test(name) && CATALOG_NAME.test(name)) {
    const base =
      'Catalog revisions are approved by compliance managers only. Use request_review with {catalog, revision} for your draft from propose_catalog_change.';
    if (mode === null || mode === 'off') return base;
    return `${base} If a compliance manager explicitly approved it in this conversation, record it with record_human_decision (action catalog.approve, target {catalog, revision}, no project), quoting their words verbatim${mode === 'confirm' ? '; the human then confirms it in SpecHub' : ''}.`;
  }
  if (HUMAN_ONLY_NAME.test(name) && DEVIATION_NAME.test(name)) {
    return 'Deviations are approved by humans only (maintainer and/or compliance manager, per project setting). Tell the human to approve it in SpecHub (project tab "Compliance"), or ask a question.';
  }
  if (HUMAN_ONLY_NAME.test(name)) {
    const base =
      'Approvals and accepting decisions are done by humans only. Use request_review for a spec revision or propose_decision, and ask a question if a human must decide.';
    if (mode === null || mode === 'off') return base;
    return `${base} If the human explicitly decided it in this conversation, record it with record_human_decision, quoting their words verbatim${mode === 'confirm' ? '; the human then confirms it in SpecHub' : ''}.`;
  }
  return `Available tools: ${TOOL_NAMES.join(', ')}.`;
}
