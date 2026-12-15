import { sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import type { AgentActor, ChatOrigin, HumanActor, ProjectRole } from '../actor.ts';
import { appendAudit } from '../audit.ts';
import { inTransaction, membershipOf, projectFor, type ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type {
  AgentMandateRow,
  AnyChatDecisionAction,
  ChatDecisionAction,
  ChatDecisionPayloadJson,
  ChatDecisionRow,
  ChatDecisionStatus,
  ChatDecisionsMode,
  Database,
  ProjectRow,
} from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import { can, type Permission } from '../permissions.ts';
import { grantCatalogMandateSchema, recordCatalogChatDecisionSchema } from '../catalog-schemas.ts';
import {
  batchConfirmSchema,
  chatDecisionFilterSchema,
  grantMandateSchema,
  MAX_MANDATE_DAYS,
  recordChatDecisionSchema,
} from '../schemas.ts';
import { approveCatalogRevision, catalogStanding, loadCatalogRevision } from './catalogs.ts';
import { resolveThread } from './comments.ts';
import { acceptDecision, parseDecisionKey, rejectDecision } from './decisions.ts';
import { iso, parseInput } from './input.ts';
import { answerQuestion } from './questions.ts';
import { approveRevision } from './specs.ts';
import { approveDeviation, canApproveDeviations } from './compliance.ts';
import { isComplianceManager, loadWorkspace, workspaceIdOf } from './workspace.ts';

/**
 * Decisions a human takes in a chat with an agent (REQ-1.29, ADR-21). The agent records them
 * with the quoted statement. Mode `confirm`: they stay pending until the named human confirms
 * them in SpecHub. Mode `delegation` (solo mode only): with an active mandate from that human
 * they take effect at once. Either way the action runs through the normal service as the human
 * (same permissions and gates); the audit entry names the agent and token as recorder.
 */
export type ChatDecisionTarget = {
  spec: string | null;
  revision: number | null;
  decision: string | null;
  thread: string | null;
  question: string | null;
  /**
   * catalog.approve (workspace level, REQ-2.15): catalog key, `revision` is its revision;
   * deviation.approve: catalog key with `control`.
   */
  catalog: string | null;
  /** deviation.approve: control ID in `catalog`. */
  control: string | null;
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
  target: ChatDecisionTarget;
  /** Short human-readable target, e.g. "SPEC-1 revision 2" or "ADR-3". */
  targetLabel: string;
  payload: ChatDecisionPayloadJson;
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

export type MandateStatus = 'active' | 'expired' | 'revoked';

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
  status: MandateStatus;
};

export type RecordChatDecisionInput = z.input<typeof recordChatDecisionSchema>;
export type ChatDecisionFilter = z.input<typeof chatDecisionFilterSchema>;
export type GrantMandateInput = z.input<typeof grantMandateSchema>;
export type RecordCatalogChatDecisionInput = z.input<typeof recordCatalogChatDecisionSchema>;
export type GrantCatalogMandateInput = z.input<typeof grantCatalogMandateSchema>;

type Trx = Transaction<Database>;
type Exec = Db | Trx;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;

/** Permission the human needs for each action (checked again when the action runs). */
const actionPermission: Record<ChatDecisionAction, Permission> = {
  approve_revision: 'spec.approve',
  accept_decision: 'decision.decide',
  reject_decision: 'decision.decide',
  resolve_thread: 'comment.create',
  answer_question: 'question.answer',
  'deviation.approve': 'deviation.approve',
};

/** Where the human does it directly in SpecHub (the "right way" in hints). */
const directWay: Record<ChatDecisionAction, string> = {
  approve_revision: 'approve the revision in SpecHub (spec page, "Freigeben")',
  accept_decision: 'accept the decision in SpecHub (decision page)',
  reject_decision: 'reject the decision in SpecHub (decision page)',
  resolve_thread: 'resolve the comment thread in SpecHub',
  answer_question: 'answer the question in SpecHub',
  'deviation.approve': 'approve the deviation in SpecHub (project tab "Compliance")',
};

/** Target and payload fields each action uses. */
const targetFields: Record<ChatDecisionAction, (keyof ChatDecisionTarget)[]> = {
  approve_revision: ['spec', 'revision'],
  accept_decision: ['decision'],
  reject_decision: ['decision'],
  resolve_thread: ['thread'],
  answer_question: ['question'],
  'deviation.approve': ['catalog', 'control'],
};
const payloadFields: Record<ChatDecisionAction, (keyof ChatDecisionPayloadJson)[]> = {
  approve_revision: ['overrideReason'],
  accept_decision: ['supersedes'],
  reject_decision: ['reason'],
  resolve_thread: [],
  answer_question: ['answer'],
  'deviation.approve': [],
};

// ---------------------------------------------------------------------------------------------
// Views

function targetOf(row: ChatDecisionRow): ChatDecisionTarget {
  const t = row.target;
  return {
    spec: t.spec ?? null,
    revision: t.revision ?? null,
    decision: t.decision ?? null,
    thread: t.thread ?? null,
    question: t.question ?? null,
    catalog: t.catalog ?? null,
    control: t.control ?? null,
  };
}

export function chatDecisionTargetLabel(
  action: AnyChatDecisionAction,
  t: ChatDecisionTarget,
): string {
  switch (action) {
    case 'catalog.approve':
      return `${t.catalog} revision ${t.revision}`;
    case 'approve_revision':
      return `${t.spec} revision ${t.revision}`;
    case 'accept_decision':
    case 'reject_decision':
      return t.decision ?? '';
    case 'resolve_thread':
      return `thread ${t.thread}`;
    case 'answer_question':
      return `question ${t.question}`;
    case 'deviation.approve':
      return `deviation of ${t.catalog} ${t.control}`;
  }
}

type DecisionJoined = ChatDecisionRow & {
  project_key: string | null;
  human_name: string;
  agent_name: string;
};

function selectDecisions(db: Exec) {
  return db
    .selectFrom('chat_decisions as c')
    .leftJoin('projects as p', 'p.id', 'c.project_id')
    .innerJoin('users as u', 'u.id', 'c.user_id')
    .innerJoin('agents as a', 'a.id', 'c.agent_id')
    .selectAll('c')
    .select(['p.key as project_key', 'u.display_name as human_name', 'a.name as agent_name']);
}

function view(r: DecisionJoined): ChatDecisionView {
  const target = targetOf(r);
  return {
    id: r.id,
    project: r.project_key,
    human: { userId: r.user_id, displayName: r.human_name },
    agent: { id: r.agent_id, name: r.agent_name },
    tokenId: r.token_id,
    mode: r.mode,
    action: r.action,
    target,
    targetLabel: chatDecisionTargetLabel(r.action, target),
    payload: r.payload ?? {},
    quote: r.quote,
    status: r.status,
    createdAt: r.created_at.toISOString(),
    decidedAt: iso(r.decided_at),
  };
}

async function loadDecisionRow(db: Exec, id: string, lock = false): Promise<DecisionJoined> {
  const row = UUID.test(id)
    ? await selectDecisions(db)
        .where('c.id', '=', id)
        .$if(lock, (q) => q.forUpdate('c'))
        .executeTakeFirst()
    : undefined;
  if (!row) throw new DomainError('NOT_FOUND', `Chat decision ${id} not found`);
  return row;
}

function mandateStatus(m: AgentMandateRow, now = Date.now()): MandateStatus {
  if (m.revoked_at) return 'revoked';
  if (m.expires_at.getTime() <= now) return 'expired';
  return 'active';
}

type MandateJoined = AgentMandateRow & {
  project_key: string | null;
  human_name: string;
  agent_name: string;
};

function selectMandates(db: Exec) {
  return db
    .selectFrom('agent_mandates as m')
    .leftJoin('projects as p', 'p.id', 'm.project_id')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .innerJoin('agents as a', 'a.id', 'm.agent_id')
    .selectAll('m')
    .select(['p.key as project_key', 'u.display_name as human_name', 'a.name as agent_name']);
}

function mandateView(m: MandateJoined): MandateView {
  return {
    id: m.id,
    project: m.project_key,
    human: { userId: m.user_id, displayName: m.human_name },
    agent: { id: m.agent_id, name: m.agent_name },
    actions: m.actions,
    createdAt: m.created_at.toISOString(),
    expiresAt: m.expires_at.toISOString(),
    revokedAt: iso(m.revoked_at),
    status: mandateStatus(m),
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers

function requireHuman(ctx: ServiceContext, what: string): HumanActor {
  if (ctx.actor.kind !== 'human') {
    throw new DomainError('FORBIDDEN', `Agents cannot ${what}.`, {
      hint: 'Only the human named in a chat decision confirms or discards it in SpecHub; mandates are granted by humans.',
    });
  }
  return ctx.actor;
}

async function workspaceOf(db: Exec, userId: string): Promise<string> {
  const u = await db
    .selectFrom('users')
    .select('workspace_id')
    .where('id', '=', userId)
    .executeTakeFirst();
  if (!u) throw new DomainError('UNAUTHENTICATED', 'Unknown user.');
  return u.workspace_id;
}

/** Project ids in which the user is admin. */
function adminProjects(db: Exec, userId: string) {
  return db
    .selectFrom('project_members')
    .select('project_id')
    .where('user_id', '=', userId)
    .where('role', '=', 'admin');
}

async function isProjectAdmin(db: Exec, user: HumanActor, projectId: string): Promise<boolean> {
  if (user.isWorkspaceAdmin) return true;
  const m = await membershipOf(db, user, projectId);
  return m.role === 'admin';
}

function modeOff(project: ProjectRow, action: ChatDecisionAction): DomainError {
  return new DomainError(
    'FORBIDDEN',
    `Project ${project.key} does not accept decisions recorded from a chat.`,
    {
      hint: `Ask the human to ${directWay[action]}; a project admin can enable chat decisions in the project settings.`,
    },
  );
}

/** The named human: by id or e-mail, in the project's workspace and member of the project. */
async function resolveHuman(
  db: Exec,
  project: ProjectRow,
  input: { humanUserId?: string | undefined; humanEmail?: string | undefined },
): Promise<{ actor: HumanActor; role: ProjectRole | undefined }> {
  const q = db
    .selectFrom('users')
    .select(['id', 'display_name', 'is_workspace_admin'])
    .where('workspace_id', '=', project.workspace_id);
  const row =
    input.humanUserId !== undefined
      ? await q.where('id', '=', input.humanUserId).executeTakeFirst()
      : await q
          .where((eb) => eb(eb.fn('lower', ['email']), '=', input.humanEmail!.toLowerCase()))
          .executeTakeFirst();
  const who = input.humanUserId ?? input.humanEmail;
  if (!row) {
    throw new DomainError('NOT_FOUND', `User ${who} not found`, {
      hint: 'Name the human with the user id or e-mail they use in SpecHub.',
    });
  }
  const actor: HumanActor = {
    kind: 'human',
    userId: row.id,
    displayName: row.display_name,
    isWorkspaceAdmin: row.is_workspace_admin,
  };
  const m = await membershipOf(db, actor, project.id);
  if (!m.role) {
    throw new DomainError('NOT_FOUND', `${row.display_name} is not a member of ${project.key}`, {
      hint: 'Only members of the project can take decisions in it.',
    });
  }
  return { actor, role: m.role };
}

/** Checks that target and payload fit the action and that the target can be decided now. */
async function validateTarget(
  db: Exec,
  project: ProjectRow,
  action: ChatDecisionAction,
  target: ChatDecisionTarget,
  payload: ChatDecisionPayloadJson,
): Promise<void> {
  const needed = targetFields[action];
  for (const f of needed) {
    if (target[f] === null) {
      throw new DomainError('VALIDATION_FAILED', `target.${f} is required for ${action}.`, {
        hint: `Give target {${needed.join(', ')}} for ${action}.`,
        details: { issues: [{ path: `target.${f}`, message: 'Required' }] },
      });
    }
  }
  for (const f of Object.keys(target) as (keyof ChatDecisionTarget)[]) {
    if (target[f] !== null && !needed.includes(f)) {
      throw validation(`target.${f} is not used by ${action}.`, {
        issues: [{ path: `target.${f}`, message: `not used by ${action}` }],
      });
    }
  }
  const allowed = payloadFields[action];
  for (const f of Object.keys(payload) as (keyof ChatDecisionPayloadJson)[]) {
    if (payload[f] !== undefined && !allowed.includes(f)) {
      throw validation(`payload.${f} is not used by ${action}.`, {
        issues: [{ path: `payload.${f}`, message: `not used by ${action}` }],
      });
    }
  }
  if (action === 'answer_question' && !payload.answer) {
    throw new DomainError('VALIDATION_FAILED', 'payload.answer is required for answer_question.', {
      hint: 'Pass the answer exactly as the human gave it.',
      details: { issues: [{ path: 'payload.answer', message: 'Required' }] },
    });
  }
  switch (action) {
    case 'approve_revision': {
      const n = Number(/^SPEC-(\d+)$/.exec(target.spec!)?.[1]);
      const rev = await db
        .selectFrom('spec_revisions as r')
        .innerJoin('specs as s', 's.id', 'r.spec_id')
        .select(['r.status'])
        .where('s.project_id', '=', project.id)
        .where('s.number', '=', n)
        .where('r.number', '=', target.revision!)
        .executeTakeFirst();
      if (!rev)
        throw new DomainError('NOT_FOUND', `${target.spec} revision ${target.revision} not found`);
      if (rev.status !== 'in_review') {
        throw new DomainError(
          'INVALID_TRANSITION',
          `${target.spec} revision ${target.revision} is ${rev.status}, not in review.`,
          { hint: 'Only revisions in review can be approved; use request_review first.' },
        );
      }
      return;
    }
    case 'accept_decision':
    case 'reject_decision': {
      const d = await db
        .selectFrom('decisions')
        .select('status')
        .where('project_id', '=', project.id)
        .where('number', '=', parseDecisionKey(target.decision!) ?? -1)
        .executeTakeFirst();
      if (!d) throw new DomainError('NOT_FOUND', `Decision ${target.decision} not found`);
      if (d.status !== 'proposed') {
        throw new DomainError(
          'INVALID_TRANSITION',
          `${target.decision} is ${d.status}; only proposed decisions can be accepted or rejected.`,
        );
      }
      return;
    }
    case 'resolve_thread': {
      const t = await db
        .selectFrom('comment_threads')
        .select('resolved_at')
        .where('id', '=', target.thread!)
        .where('project_id', '=', project.id)
        .executeTakeFirst();
      if (!t) throw new DomainError('NOT_FOUND', `Comment thread ${target.thread} not found`);
      if (t.resolved_at !== null) {
        throw new DomainError(
          'INVALID_TRANSITION',
          `Comment thread ${target.thread} is already resolved.`,
        );
      }
      return;
    }
    case 'answer_question': {
      const q = await db
        .selectFrom('questions')
        .select('status')
        .where('id', '=', target.question!)
        .where('project_id', '=', project.id)
        .executeTakeFirst();
      if (!q) throw new DomainError('NOT_FOUND', `Question ${target.question} not found`);
      if (q.status !== 'open') {
        throw new DomainError(
          'INVALID_TRANSITION',
          `Question ${target.question} is already answered.`,
        );
      }
      return;
    }
    case 'deviation.approve': {
      const row = await deviationRow(db, project, target);
      if (row.deviation_state !== 'proposed') {
        throw new DomainError(
          'INVALID_TRANSITION',
          `The deviation of ${target.catalog} ${target.control} is ${row.deviation_state}, not proposed.`,
          { hint: 'Only proposed deviations can be approved.' },
        );
      }
      return;
    }
  }
}

/** The active deviation row named by a `deviation.approve` target. */
async function deviationRow(db: Exec, project: ProjectRow, target: ChatDecisionTarget) {
  const row = await db
    .selectFrom('control_applicability as a')
    .innerJoin('catalogs as c', 'c.id', 'a.catalog_id')
    .select(['a.version', 'a.deviation_state'])
    .where('a.project_id', '=', project.id)
    .where('c.key', '=', target.catalog!)
    .where('a.control_id', '=', target.control!)
    .where('a.status', '=', 'deviation')
    .where('a.archived_at', 'is', null)
    .executeTakeFirst();
  if (!row) {
    throw new DomainError(
      'NOT_FOUND',
      `No deviation for ${target.catalog} ${target.control} in ${project.key}`,
    );
  }
  return row;
}

/** Whether the human may take the action (deviations follow the project's deviationApproval). */
async function humanMay(
  db: Exec,
  human: HumanActor,
  project: ProjectRow,
  action: ChatDecisionAction,
  role: ProjectRole | undefined,
): Promise<boolean> {
  if (action === 'deviation.approve') return canApproveDeviations(db, human, project);
  return can(human, actionPermission[action], { role });
}

/**
 * Performs the action as the human (with the chat origin on the actor) inside `trx`, through
 * the regular service: same permissions, gates and audit. Versions are read at this moment.
 */
async function performAction(
  trx: Trx,
  human: HumanActor,
  project: ProjectRow,
  row: ChatDecisionRow,
  requestId: string | undefined,
): Promise<void> {
  const ctx: ServiceContext = { db: trx as unknown as Db, actor: human, requestId };
  const t = targetOf(row);
  const p = row.payload ?? {};
  switch (row.action) {
    case 'approve_revision': {
      const n = Number(/^SPEC-(\d+)$/.exec(t.spec!)?.[1]);
      const rev = await trx
        .selectFrom('spec_revisions as r')
        .innerJoin('specs as s', 's.id', 'r.spec_id')
        .select('r.version')
        .where('s.project_id', '=', project.id)
        .where('s.number', '=', n)
        .where('r.number', '=', t.revision!)
        .executeTakeFirst();
      if (!rev) throw new DomainError('NOT_FOUND', `${t.spec} revision ${t.revision} not found`);
      await approveRevision(
        ctx,
        project.key,
        t.spec!,
        t.revision!,
        rev.version,
        p.overrideReason ? { override: { reason: p.overrideReason } } : {},
      );
      return;
    }
    case 'accept_decision':
    case 'reject_decision': {
      const d = await trx
        .selectFrom('decisions')
        .select('version')
        .where('project_id', '=', project.id)
        .where('number', '=', parseDecisionKey(t.decision!) ?? -1)
        .executeTakeFirst();
      if (!d) throw new DomainError('NOT_FOUND', `Decision ${t.decision} not found`);
      if (row.action === 'accept_decision') {
        await acceptDecision(ctx, project.key, t.decision!, d.version, {
          supersedes: p.supersedes ?? null,
        });
      } else {
        await rejectDecision(ctx, project.key, t.decision!, d.version, p.reason ?? null);
      }
      return;
    }
    case 'resolve_thread':
      await resolveThread(ctx, project.key, t.thread!, true);
      return;
    case 'answer_question': {
      const q = await trx
        .selectFrom('questions')
        .select('version')
        .where('id', '=', t.question!)
        .where('project_id', '=', project.id)
        .executeTakeFirst();
      if (!q) throw new DomainError('NOT_FOUND', `Question ${t.question} not found`);
      await answerQuestion(ctx, project.key, t.question!, p.answer ?? '', q.version);
      return;
    }
    case 'deviation.approve': {
      const d = await deviationRow(trx, project, t);
      await approveDeviation(ctx, project.key, t.catalog!, t.control!, d.version);
      return;
    }
  }
}

function originOf(row: ChatDecisionRow, agentLabel: string): ChatOrigin {
  return {
    chatDecisionId: row.id,
    mode: row.mode,
    agentId: row.agent_id,
    agentLabel,
    tokenId: row.token_id,
    quote: row.quote,
    recordedAt: row.created_at.toISOString(),
  };
}

async function auditDecision(
  trx: Trx,
  actor: ServiceContext['actor'],
  requestId: string | undefined,
  project: { id: string; key: string } | null,
  action: string,
  id: string,
  before: unknown,
  after: unknown,
): Promise<void> {
  await appendAudit(trx, actor, {
    projectId: project?.id ?? null,
    action,
    objectType: 'chat_decision',
    objectId: `${project?.key ?? 'workspace'}/chat-decisions/${id}`,
    before,
    after,
    requestId,
  });
}

/** Active mandate of `human` for this agent, project and action; FORBIDDEN with a hint if none. */
async function activeMandate(
  trx: Trx,
  project: ProjectRow,
  human: HumanActor,
  agent: AgentActor,
  action: ChatDecisionAction,
): Promise<AgentMandateRow> {
  const rows = await trx
    .selectFrom('agent_mandates')
    .selectAll()
    .where('project_id', '=', project.id)
    .where('user_id', '=', human.userId)
    .where('agent_id', '=', agent.agentId)
    .orderBy('created_at', 'desc')
    .execute();
  const now = Date.now();
  const active = rows.find((m) => mandateStatus(m, now) === 'active' && m.actions.includes(action));
  if (active) return active;
  const latest = rows.find((m) => m.actions.includes(action)) ?? rows[0];
  const why = !latest
    ? `${human.displayName} has not granted this agent a mandate in ${project.key}`
    : mandateStatus(latest, now) === 'revoked'
      ? `the mandate from ${human.displayName} was revoked`
      : mandateStatus(latest, now) === 'expired'
        ? `the mandate from ${human.displayName} has expired`
        : `the mandate from ${human.displayName} does not cover ${action}`;
  throw new DomainError('FORBIDDEN', `Cannot apply ${action}: ${why}.`, {
    hint: `Ask ${human.displayName} to ${directWay[action]}, or to grant you a new mandate in SpecHub (Vollmachten, at most ${MAX_MANDATE_DAYS} days).`,
    details: { mandate: latest ? mandateStatus(latest, now) : 'none' },
  });
}

// ---------------------------------------------------------------------------------------------
// Recording (agents)

/**
 * An agent records a decision the human explicitly took in the conversation, with the quote.
 * `confirm`: stored as pending for the human. `delegation`: applied at once under an active
 * mandate, as the human. `off`: FORBIDDEN with a hint naming the direct way.
 */
export async function recordChatDecision(
  ctx: ServiceContext,
  projectKey: string,
  input: RecordChatDecisionInput,
): Promise<ChatDecisionView> {
  const agent = ctx.actor;
  if (agent.kind !== 'agent') {
    throw new DomainError('FORBIDDEN', 'Only agents record chat decisions.', {
      hint: 'Humans decide directly in SpecHub (approve, accept, resolve, answer).',
    });
  }
  const data = parseInput(recordChatDecisionSchema, input);
  const target: ChatDecisionTarget = {
    spec: data.target.spec ?? null,
    revision: data.target.revision ?? null,
    decision: data.target.decision ?? null,
    thread: data.target.thread ?? null,
    question: data.target.question ?? null,
    catalog: data.target.catalog ?? null,
    control: data.target.control ?? null,
  };
  const payload: ChatDecisionPayloadJson = Object.fromEntries(
    Object.entries(data.payload ?? {}).filter(([, v]) => v !== undefined && v !== ''),
  );
  return inTransaction(ctx.db, async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'chat_decision.record');
    const mode: ChatDecisionsMode = project.chat_decisions;
    if (mode === 'off') throw modeOff(project, data.action);
    const { actor: human, role } = await resolveHuman(trx, project, data);
    if (!(await humanMay(trx, human, project, data.action, role))) {
      throw new DomainError(
        'FORBIDDEN',
        `${human.displayName} (${role}) may not ${data.action.replace('_', ' ')} in ${project.key}.`,
        { hint: 'Only record decisions the human is allowed to take; ask a maintainer instead.' },
      );
    }
    await validateTarget(trx, project, data.action, target, payload);
    const storedTarget = Object.fromEntries(Object.entries(target).filter(([, v]) => v !== null));
    if (mode === 'confirm') {
      const dup = await trx
        .selectFrom('chat_decisions')
        .select('id')
        .where('project_id', '=', project.id)
        .where('user_id', '=', human.userId)
        .where('action', '=', data.action)
        .where('status', '=', 'pending')
        .where(sql<boolean>`target = ${JSON.stringify(storedTarget)}::jsonb`)
        .executeTakeFirst();
      if (dup) {
        throw new DomainError('CONFLICT', `This decision is already recorded (${dup.id}).`, {
          hint: `It is waiting for ${human.displayName} to confirm it in SpecHub ("Im Chat entschieden").`,
          details: { id: dup.id },
        });
      }
    }
    const mandate =
      mode === 'delegation'
        ? await activeMandate(trx, project, human, agent, data.action)
        : undefined;
    const inserted = await trx
      .insertInto('chat_decisions')
      .values({
        project_id: project.id,
        workspace_id: project.workspace_id,
        user_id: human.userId,
        agent_id: agent.agentId,
        token_id: agent.tokenId,
        mandate_id: mandate?.id ?? null,
        mode,
        action: data.action,
        target: JSON.stringify(storedTarget),
        payload: JSON.stringify(payload),
        quote: data.quote,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const pending = await loadDecisionRow(trx, inserted.id, true);
    await auditDecision(
      trx,
      agent,
      ctx.requestId,
      { id: project.id, key: project.key },
      'chat_decision.recorded',
      pending.id,
      undefined,
      { ...view(pending), ...(mandate && { mandateId: mandate.id }) },
    );
    if (mode === 'confirm') return view(pending);
    const onBehalf: HumanActor = { ...human, onBehalf: originOf(pending, agent.displayName) };
    await performAction(trx, onBehalf, project, pending, ctx.requestId);
    await trx
      .updateTable('chat_decisions')
      .set({ status: 'applied', decided_at: new Date() })
      .where('id', '=', pending.id)
      .execute();
    return view(await loadDecisionRow(trx, pending.id));
  });
}

// ---------------------------------------------------------------------------------------------
// Inbox (humans)

/**
 * Chat decisions for the caller: by default those naming the caller. `all`: workspace admins
 * see every one of the workspace, project admins those of projects they administer.
 */
export async function listChatDecisions(
  ctx: ServiceContext,
  filter: ChatDecisionFilter = {},
): Promise<ChatDecisionView[]> {
  const user = requireHuman(ctx, 'list chat decisions');
  const f = parseInput(chatDecisionFilterSchema, filter);
  const project = f.project ? await projectFor(ctx, f.project, 'project.read') : null;
  const workspaceId = await workspaceOf(ctx.db, user.userId);
  const rows = await selectDecisions(ctx.db)
    .where('c.workspace_id', '=', workspaceId)
    .$if(!f.all, (q) => q.where('c.user_id', '=', user.userId))
    .$if(!!f.all && !user.isWorkspaceAdmin, (q) =>
      q.where('c.project_id', 'in', adminProjects(ctx.db, user.userId)),
    )
    .$if(project !== null, (q) => q.where('c.project_id', '=', project!.id))
    .$if(f.status !== undefined, (q) => q.where('c.status', '=', f.status!))
    .orderBy('c.created_at', 'desc')
    .orderBy('c.id')
    .limit(200)
    .execute();
  return rows.map(view);
}

/** Only the named human confirms: the action then runs as that human (ADR-21). */
export async function confirmChatDecision(
  ctx: ServiceContext,
  id: string,
): Promise<ChatDecisionView> {
  const user = requireHuman(ctx, 'confirm chat decisions');
  return inTransaction(ctx.db, async (trx) => {
    const row = await loadDecisionRow(trx, id, true);
    const workspaceId = await workspaceOf(trx, user.userId);
    if (row.workspace_id !== workspaceId)
      throw new DomainError('NOT_FOUND', `Chat decision ${id} not found`);
    if (row.project_id === null) return confirmCatalogDecision(ctx, trx, user, row);
    const project = await trx
      .selectFrom('projects')
      .selectAll()
      .where('id', '=', row.project_id)
      .executeTakeFirstOrThrow();
    if (row.user_id !== user.userId) {
      throw new DomainError('FORBIDDEN', `Only ${row.human_name} can confirm this chat decision.`, {
        hint: 'A chat decision takes effect only when the human who took it confirms it. Decide yourself directly in SpecHub instead.',
      });
    }
    if (row.status !== 'pending') {
      throw new DomainError('INVALID_TRANSITION', `Chat decision ${id} is already ${row.status}.`);
    }
    const onBehalf: HumanActor = { ...user, onBehalf: originOf(row, row.agent_name) };
    await performAction(trx, onBehalf, project, row, ctx.requestId);
    await trx
      .updateTable('chat_decisions')
      .set({ status: 'confirmed', decided_at: new Date() })
      .where('id', '=', row.id)
      .execute();
    const after = await loadDecisionRow(trx, row.id);
    await auditDecision(
      trx,
      user,
      ctx.requestId,
      { id: project.id, key: project.key },
      'chat_decision.confirmed',
      row.id,
      { status: row.status },
      view(after),
    );
    return view(after);
  });
}

/** Confirms several; each in its own transaction, failures are reported per item. */
export async function confirmChatDecisions(
  ctx: ServiceContext,
  input: z.input<typeof batchConfirmSchema>,
): Promise<BatchConfirmResult> {
  requireHuman(ctx, 'confirm chat decisions');
  const { ids } = parseInput(batchConfirmSchema, input);
  const items: BatchConfirmResult['items'] = [];
  for (const id of [...new Set(ids)]) {
    try {
      const v = await confirmChatDecision(ctx, id);
      items.push({ id, ok: true, status: v.status, error: null });
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      items.push({
        id,
        ok: false,
        status: null,
        error: { code: e.code, message: e.message, hint: e.hint ?? null },
      });
    }
  }
  return { items };
}

/** The named human (or a project admin) discards a pending chat decision. */
export async function discardChatDecision(
  ctx: ServiceContext,
  id: string,
): Promise<ChatDecisionView> {
  const user = requireHuman(ctx, 'discard chat decisions');
  return inTransaction(ctx.db, async (trx) => {
    const row = await loadDecisionRow(trx, id, true);
    const workspaceId = await workspaceOf(trx, user.userId);
    if (row.workspace_id !== workspaceId)
      throw new DomainError('NOT_FOUND', `Chat decision ${id} not found`);
    const project =
      row.project_id === null
        ? null
        : await trx
            .selectFrom('projects')
            .select(['id', 'key', 'workspace_id'])
            .where('id', '=', row.project_id)
            .executeTakeFirstOrThrow();
    const mayModerate = project
      ? await isProjectAdmin(trx, user, project.id)
      : user.isWorkspaceAdmin;
    if (row.user_id !== user.userId && !mayModerate) {
      throw new DomainError('FORBIDDEN', `Only ${row.human_name} can discard this chat decision.`, {
        hint: project
          ? 'The named human or a project admin discards chat decisions.'
          : 'The named human or a workspace admin discards catalog chat decisions.',
      });
    }
    if (row.status !== 'pending') {
      throw new DomainError('INVALID_TRANSITION', `Chat decision ${id} is already ${row.status}.`);
    }
    await trx
      .updateTable('chat_decisions')
      .set({ status: 'discarded', decided_at: new Date() })
      .where('id', '=', row.id)
      .execute();
    const after = await loadDecisionRow(trx, row.id);
    await auditDecision(
      trx,
      user,
      ctx.requestId,
      project ?? null,
      'chat_decision.discarded',
      row.id,
      { status: row.status },
      view(after),
    );
    return view(after);
  });
}

// ---------------------------------------------------------------------------------------------
// Mandates (delegation, solo mode only)

/**
 * A human grants an agent a mandate for this project: the listed actions, at most 30 days.
 * Only in projects with chat decisions by delegation; the agent needs scope `propose`.
 */
export async function grantMandate(
  ctx: ServiceContext,
  projectKey: string,
  input: GrantMandateInput,
): Promise<MandateView> {
  const user = requireHuman(ctx, 'grant mandates');
  const data = parseInput(grantMandateSchema, input);
  const now = Date.now();
  const expiresAt =
    data.expiresInDays !== undefined
      ? new Date(now + data.expiresInDays * DAY_MS)
      : new Date(data.expiresAt!);
  if (expiresAt.getTime() <= now || expiresAt.getTime() > now + MAX_MANDATE_DAYS * DAY_MS) {
    throw new DomainError('VALIDATION_FAILED', 'expiresAt: must lie in the next 30 days.', {
      hint: `A mandate lasts at most ${MAX_MANDATE_DAYS} days; grant a new one when it expires.`,
      details: { issues: [{ path: 'expiresAt', message: 'at most 30 days ahead' }] },
    });
  }
  const actions = [...new Set(data.actions)];
  return inTransaction(ctx.db, async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'mandate.grant');
    if (project.chat_decisions !== 'delegation') {
      throw new DomainError(
        'CONFLICT',
        `Project ${project.key} does not use chat decisions by delegation.`,
        {
          hint: 'A project admin can switch chat decisions to "delegation" (Vollmacht) in the project settings; it requires solo mode.',
        },
      );
    }
    const m = await membershipOf(trx, user, project.id);
    for (const a of actions) {
      if (!(await humanMay(trx, user, project, a, m.role))) {
        throw new DomainError(
          'FORBIDDEN',
          `You may not ${a.replace('_', ' ')} in ${project.key}.`,
          {
            hint: 'A mandate can only cover actions you may take yourself.',
          },
        );
      }
    }
    const agent = UUID.test(data.agentId)
      ? await trx
          .selectFrom('agent_project_scopes as s')
          .innerJoin('agents as a', 'a.id', 's.agent_id')
          .select(['a.id', 's.scope'])
          .where('s.agent_id', '=', data.agentId)
          .where('s.project_id', '=', project.id)
          .where('a.disabled_at', 'is', null)
          .executeTakeFirst()
      : undefined;
    if (!agent) {
      throw new DomainError('NOT_FOUND', `Agent ${data.agentId} not found in ${project.key}`, {
        hint: 'Choose an active agent that works in this project.',
      });
    }
    if (agent.scope !== 'propose') {
      throw new DomainError('VALIDATION_FAILED', 'The agent has read-only access to the project.', {
        hint: 'Only agents with scope "propose" can record decisions; ask a project admin.',
      });
    }
    const row = await trx
      .insertInto('agent_mandates')
      .values({
        project_id: project.id,
        workspace_id: project.workspace_id,
        user_id: user.userId,
        agent_id: agent.id,
        actions,
        expires_at: expiresAt,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const v = mandateView(
      await selectMandates(trx).where('m.id', '=', row.id).executeTakeFirstOrThrow(),
    );
    const { status: _s, ...snapshot } = v;
    await appendAudit(trx, user, {
      projectId: project.id,
      action: 'mandate.granted',
      objectType: 'agent_mandate',
      objectId: `${project.key}/mandates/${v.id}`,
      after: snapshot,
      requestId: ctx.requestId,
    });
    return v;
  });
}

/** Mandates the caller granted; with `all` project admins see those of their projects. */
export async function listMandates(
  ctx: ServiceContext,
  filter: { project?: string | undefined; all?: boolean | undefined } = {},
): Promise<MandateView[]> {
  const user = requireHuman(ctx, 'list mandates');
  const project = filter.project ? await projectFor(ctx, filter.project, 'project.read') : null;
  const workspaceId = await workspaceOf(ctx.db, user.userId);
  const rows = await selectMandates(ctx.db)
    .where('m.workspace_id', '=', workspaceId)
    .$if(!filter.all, (q) => q.where('m.user_id', '=', user.userId))
    .$if(!!filter.all && !user.isWorkspaceAdmin, (q) =>
      q.where('m.project_id', 'in', adminProjects(ctx.db, user.userId)),
    )
    .$if(project !== null, (q) => q.where('m.project_id', '=', project!.id))
    .orderBy('m.created_at', 'desc')
    .orderBy('m.id')
    .limit(200)
    .execute();
  return rows.map(mandateView);
}

/** The granting human, a project admin or a workspace admin revokes a mandate. */
export async function revokeMandate(
  ctx: ServiceContext,
  projectKey: string,
  id: string,
): Promise<MandateView> {
  const user = requireHuman(ctx, 'revoke mandates');
  return inTransaction(ctx.db, async (trx) => {
    const project = await projectFor({ ...ctx, db: trx }, projectKey, 'project.read');
    const row = UUID.test(id)
      ? await selectMandates(trx)
          .where('m.id', '=', id)
          .where('m.project_id', '=', project.id)
          .forUpdate('m')
          .executeTakeFirst()
      : undefined;
    if (!row) throw new DomainError('NOT_FOUND', `Mandate ${id} not found`);
    if (row.user_id !== user.userId && !(await isProjectAdmin(trx, user, project.id))) {
      throw new DomainError('FORBIDDEN', 'You cannot revoke this mandate.', {
        hint: 'The human who granted it or a project admin revokes a mandate.',
      });
    }
    if (row.revoked_at) {
      throw new DomainError('INVALID_TRANSITION', `Mandate ${id} is already revoked.`);
    }
    const before = mandateView(row);
    await trx
      .updateTable('agent_mandates')
      .set({ revoked_at: new Date(), revoked_by: user.userId })
      .where('id', '=', row.id)
      .execute();
    const after = mandateView(
      await selectMandates(trx).where('m.id', '=', row.id).executeTakeFirstOrThrow(),
    );
    await appendAudit(trx, user, {
      projectId: project.id,
      action: 'mandate.revoked',
      objectType: 'agent_mandate',
      objectId: `${project.key}/mandates/${row.id}`,
      before,
      after,
      requestId: ctx.requestId,
    });
    return after;
  });
}

/** Whether an agent may record chat decisions in the project (for MCP hints). */
export async function chatDecisionsModeFor(
  ctx: ServiceContext,
  projectKey: string | undefined,
): Promise<ChatDecisionsMode | null> {
  if (ctx.actor.kind !== 'agent') return null;
  const agent = ctx.actor;
  const rows = await ctx.db
    .selectFrom('agent_project_scopes as s')
    .innerJoin('projects as p', 'p.id', 's.project_id')
    .select(['p.key', 'p.chat_decisions'])
    .where('s.agent_id', '=', agent.agentId)
    .where('s.scope', '=', 'propose')
    .$if(projectKey !== undefined, (q) => q.where('p.key', '=', projectKey!))
    .execute();
  if (rows.some((r) => r.chat_decisions === 'delegation')) return 'delegation';
  if (rows.some((r) => r.chat_decisions === 'confirm')) return 'confirm';
  return rows.length ? 'off' : null;
}

// ---------------------------------------------------------------------------------------------
// Workspace level: catalog approvals decided in a chat (REQ-2.15)

const catalogDirectWay =
  'approve the catalog revision in SpecHub (Kataloge → revision → "Freigeben")';

/** Applies a pending or delegated catalog decision as the human (approval gates apply). */
async function performCatalogAction(
  trx: Trx,
  human: HumanActor,
  row: ChatDecisionRow,
  requestId: string | undefined,
): Promise<void> {
  const ctx: ServiceContext = { db: trx as unknown as Db, actor: human, requestId };
  const t = targetOf(row);
  const catalog = await trx
    .selectFrom('catalogs')
    .selectAll()
    .where('workspace_id', '=', row.workspace_id)
    .where('key', '=', t.catalog!)
    .executeTakeFirst();
  if (!catalog) throw new DomainError('NOT_FOUND', `Catalog ${t.catalog} not found`);
  const rev = await loadCatalogRevision(trx, catalog, t.revision!);
  const p = row.payload ?? {};
  await approveCatalogRevision(
    ctx,
    catalog.key,
    rev.number,
    rev.version,
    p.overrideReason ? { override: { reason: p.overrideReason } } : {},
  );
}

async function confirmCatalogDecision(
  ctx: ServiceContext,
  trx: Trx,
  user: HumanActor,
  row: DecisionJoined,
): Promise<ChatDecisionView> {
  if (row.user_id !== user.userId) {
    throw new DomainError('FORBIDDEN', `Only ${row.human_name} can confirm this chat decision.`, {
      hint: 'A chat decision takes effect only when the human who took it confirms it. Decide yourself directly in SpecHub instead.',
    });
  }
  if (row.status !== 'pending') {
    throw new DomainError(
      'INVALID_TRANSITION',
      `Chat decision ${row.id} is already ${row.status}.`,
    );
  }
  const onBehalf: HumanActor = { ...user, onBehalf: originOf(row, row.agent_name) };
  await performCatalogAction(trx, onBehalf, row, ctx.requestId);
  await trx
    .updateTable('chat_decisions')
    .set({ status: 'confirmed', decided_at: new Date() })
    .where('id', '=', row.id)
    .execute();
  const after = await loadDecisionRow(trx, row.id);
  await auditDecision(
    trx,
    user,
    ctx.requestId,
    null,
    'chat_decision.confirmed',
    row.id,
    { status: row.status },
    view(after),
  );
  return view(after);
}

/** The named human: by id or e-mail, in the workspace, holding the compliance manager role. */
async function resolveComplianceManager(
  db: Exec,
  workspaceId: string,
  input: { humanUserId?: string | undefined; humanEmail?: string | undefined },
): Promise<HumanActor> {
  const q = db
    .selectFrom('users')
    .select(['id', 'display_name', 'is_workspace_admin'])
    .where('workspace_id', '=', workspaceId);
  const row =
    input.humanUserId !== undefined
      ? await q.where('id', '=', input.humanUserId).executeTakeFirst()
      : await q
          .where((eb) => eb(eb.fn('lower', ['email']), '=', input.humanEmail!.toLowerCase()))
          .executeTakeFirst();
  if (!row) {
    throw new DomainError('NOT_FOUND', `User ${input.humanUserId ?? input.humanEmail} not found`, {
      hint: 'Name the human with the user id or e-mail they use in SpecHub.',
    });
  }
  if (!(await isComplianceManager(db, row.id))) {
    throw new DomainError('FORBIDDEN', `${row.display_name} is not a compliance manager.`, {
      hint: 'Only compliance managers approve catalog revisions; record only decisions the human may take.',
    });
  }
  return {
    kind: 'human',
    userId: row.id,
    displayName: row.display_name,
    isWorkspaceAdmin: row.is_workspace_admin,
  };
}

/**
 * An agent with catalog scope `propose` records a catalog approval a compliance manager took
 * in the conversation. Workspace setting `catalogChatDecisions`: `confirm` → pending for the
 * human (the revision stays in review, AC-2.15.1); `delegation` → applied at once under an
 * active catalog mandate, as the human (AC-2.15.2); `off` → FORBIDDEN.
 */
export async function recordCatalogChatDecision(
  ctx: ServiceContext,
  input: RecordCatalogChatDecisionInput,
): Promise<ChatDecisionView> {
  const agent = ctx.actor;
  if (agent.kind !== 'agent') {
    throw new DomainError('FORBIDDEN', 'Only agents record chat decisions.', {
      hint: 'Humans decide directly in SpecHub (approve the catalog revision).',
    });
  }
  const data = parseInput(recordCatalogChatDecisionSchema, input);
  const payload: ChatDecisionPayloadJson = data.payload?.overrideReason
    ? { overrideReason: data.payload.overrideReason }
    : {};
  return inTransaction(ctx.db, async (trx) => {
    const workspaceId = await workspaceIdOf(trx, agent);
    const catalog = await trx
      .selectFrom('catalogs')
      .selectAll()
      .where('workspace_id', '=', workspaceId)
      .where('key', '=', data.target.catalog)
      .executeTakeFirst();
    if (!catalog) throw new DomainError('NOT_FOUND', `Catalog ${data.target.catalog} not found`);
    const s = await catalogStanding(trx, agent, catalog.id);
    if (s.agentScope !== 'propose') {
      throw new DomainError(
        s.agentScope ? 'SCOPE_INSUFFICIENT' : 'FORBIDDEN',
        `This agent cannot record decisions for catalog ${catalog.key}.`,
        { hint: 'A catalog scope "propose" is required; ask a compliance manager.' },
      );
    }
    const ws = await loadWorkspace(trx, workspaceId);
    const mode: ChatDecisionsMode = ws.catalog_chat_decisions;
    if (mode === 'off') {
      throw new DomainError(
        'FORBIDDEN',
        'The workspace does not accept catalog decisions recorded from a chat.',
        {
          hint: `Ask the human to ${catalogDirectWay}; a workspace admin can enable catalog chat decisions.`,
        },
      );
    }
    const human = await resolveComplianceManager(trx, workspaceId, data);
    const rev = await loadCatalogRevision(trx, catalog, data.target.revision);
    if (rev.status !== 'in_review') {
      throw new DomainError(
        'INVALID_TRANSITION',
        `${catalog.key} revision ${rev.number} is ${rev.status}, not in review.`,
        { hint: 'Only revisions in review can be approved; request a review (submit) first.' },
      );
    }
    const storedTarget = { catalog: catalog.key, revision: rev.number };
    if (mode === 'confirm') {
      const dup = await trx
        .selectFrom('chat_decisions')
        .select('id')
        .where('workspace_id', '=', workspaceId)
        .where('project_id', 'is', null)
        .where('user_id', '=', human.userId)
        .where('action', '=', 'catalog.approve')
        .where('status', '=', 'pending')
        .where(sql<boolean>`target = ${JSON.stringify(storedTarget)}::jsonb`)
        .executeTakeFirst();
      if (dup) {
        throw new DomainError('CONFLICT', `This decision is already recorded (${dup.id}).`, {
          hint: `It is waiting for ${human.displayName} to confirm it in SpecHub ("Im Chat entschieden").`,
          details: { id: dup.id },
        });
      }
    }
    const mandate =
      mode === 'delegation'
        ? await activeCatalogMandate(trx, workspaceId, human, agent)
        : undefined;
    const inserted = await trx
      .insertInto('chat_decisions')
      .values({
        project_id: null,
        workspace_id: workspaceId,
        user_id: human.userId,
        agent_id: agent.agentId,
        token_id: agent.tokenId,
        mandate_id: mandate?.id ?? null,
        mode,
        action: 'catalog.approve',
        target: JSON.stringify(storedTarget),
        payload: JSON.stringify(payload),
        quote: data.quote,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const pending = await loadDecisionRow(trx, inserted.id, true);
    await auditDecision(
      trx,
      agent,
      ctx.requestId,
      null,
      'chat_decision.recorded',
      pending.id,
      undefined,
      { ...view(pending), ...(mandate && { mandateId: mandate.id }) },
    );
    if (mode === 'confirm') return view(pending);
    const onBehalf: HumanActor = { ...human, onBehalf: originOf(pending, agent.displayName) };
    await performCatalogAction(trx, onBehalf, pending, ctx.requestId);
    await trx
      .updateTable('chat_decisions')
      .set({ status: 'applied', decided_at: new Date() })
      .where('id', '=', pending.id)
      .execute();
    return view(await loadDecisionRow(trx, pending.id));
  });
}

async function activeCatalogMandate(
  trx: Trx,
  workspaceId: string,
  human: HumanActor,
  agent: AgentActor,
): Promise<AgentMandateRow> {
  const rows = await trx
    .selectFrom('agent_mandates')
    .selectAll()
    .where('workspace_id', '=', workspaceId)
    .where('project_id', 'is', null)
    .where('user_id', '=', human.userId)
    .where('agent_id', '=', agent.agentId)
    .orderBy('created_at', 'desc')
    .execute();
  const now = Date.now();
  const active = rows.find((m) => mandateStatus(m, now) === 'active');
  if (active) return active;
  const latest = rows[0];
  const why = !latest
    ? `${human.displayName} has not granted this agent a catalog mandate`
    : `the catalog mandate from ${human.displayName} ${mandateStatus(latest, now) === 'revoked' ? 'was revoked' : 'has expired'}`;
  throw new DomainError('FORBIDDEN', `Cannot apply catalog.approve: ${why}.`, {
    hint: `Ask ${human.displayName} to ${catalogDirectWay}, or to grant you a new catalog mandate in SpecHub (at most ${MAX_MANDATE_DAYS} days).`,
    details: { mandate: latest ? mandateStatus(latest, now) : 'none' },
  });
}

/**
 * A compliance manager grants an agent a workspace-level mandate for catalog approvals (at
 * most 30 days). Only with `catalogChatDecisions` delegation; the agent needs catalog scope
 * `propose` (for some or all catalogs).
 */
export async function grantCatalogMandate(
  ctx: ServiceContext,
  input: GrantCatalogMandateInput,
): Promise<MandateView> {
  const user = requireHuman(ctx, 'grant mandates');
  const data = parseInput(grantCatalogMandateSchema, input);
  const now = Date.now();
  const expiresAt =
    data.expiresInDays !== undefined
      ? new Date(now + data.expiresInDays * DAY_MS)
      : new Date(data.expiresAt!);
  if (expiresAt.getTime() <= now || expiresAt.getTime() > now + MAX_MANDATE_DAYS * DAY_MS) {
    throw new DomainError('VALIDATION_FAILED', 'expiresAt: must lie in the next 30 days.', {
      hint: `A mandate lasts at most ${MAX_MANDATE_DAYS} days; grant a new one when it expires.`,
      details: { issues: [{ path: 'expiresAt', message: 'at most 30 days ahead' }] },
    });
  }
  return inTransaction(ctx.db, async (trx) => {
    const workspaceId = await workspaceIdOf(trx, user);
    if (!(await isComplianceManager(trx, user.userId))) {
      throw new DomainError('FORBIDDEN', 'Only compliance managers grant catalog mandates.', {
        hint: 'A mandate can only cover actions you may take yourself.',
      });
    }
    const ws = await loadWorkspace(trx, workspaceId);
    if (ws.catalog_chat_decisions !== 'delegation') {
      throw new DomainError(
        'CONFLICT',
        'The workspace does not use catalog chat decisions by delegation.',
        {
          hint: 'A workspace admin can set catalogChatDecisions to "delegation"; it requires catalog solo mode.',
        },
      );
    }
    const agent = UUID.test(data.agentId)
      ? await trx
          .selectFrom('agents')
          .select(['id', 'disabled_at'])
          .where('id', '=', data.agentId)
          .where('workspace_id', '=', workspaceId)
          .executeTakeFirst()
      : undefined;
    if (!agent || agent.disabled_at) {
      throw new DomainError('NOT_FOUND', `Agent ${data.agentId} not found`, {
        hint: 'Choose an active agent with a catalog scope.',
      });
    }
    const scope = await trx
      .selectFrom('agent_catalog_scopes')
      .select('scope')
      .where('agent_id', '=', agent.id)
      .where('scope', '=', 'propose')
      .executeTakeFirst();
    if (!scope) {
      throw new DomainError('VALIDATION_FAILED', 'The agent has no catalog scope "propose".', {
        hint: 'Only agents with catalog scope "propose" can record decisions; set one first.',
      });
    }
    const row = await trx
      .insertInto('agent_mandates')
      .values({
        project_id: null,
        workspace_id: workspaceId,
        user_id: user.userId,
        agent_id: agent.id,
        actions: ['catalog.approve'],
        expires_at: expiresAt,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const v = mandateView(
      await selectMandates(trx).where('m.id', '=', row.id).executeTakeFirstOrThrow(),
    );
    const { status: _s, ...snapshot } = v;
    await appendAudit(trx, user, {
      projectId: null,
      action: 'mandate.granted',
      objectType: 'agent_mandate',
      objectId: `workspace/mandates/${v.id}`,
      after: snapshot,
      requestId: ctx.requestId,
    });
    return v;
  });
}

/** The granting human or a workspace admin revokes a workspace-level mandate. */
export async function revokeCatalogMandate(ctx: ServiceContext, id: string): Promise<MandateView> {
  const user = requireHuman(ctx, 'revoke mandates');
  return inTransaction(ctx.db, async (trx) => {
    const workspaceId = await workspaceIdOf(trx, user);
    const row = UUID.test(id)
      ? await selectMandates(trx)
          .where('m.id', '=', id)
          .where('m.workspace_id', '=', workspaceId)
          .where('m.project_id', 'is', null)
          .forUpdate('m')
          .executeTakeFirst()
      : undefined;
    if (!row) throw new DomainError('NOT_FOUND', `Mandate ${id} not found`);
    if (row.user_id !== user.userId && !user.isWorkspaceAdmin) {
      throw new DomainError('FORBIDDEN', 'You cannot revoke this mandate.', {
        hint: 'The human who granted it or a workspace admin revokes a catalog mandate.',
      });
    }
    if (row.revoked_at) {
      throw new DomainError('INVALID_TRANSITION', `Mandate ${id} is already revoked.`);
    }
    const before = mandateView(row);
    await trx
      .updateTable('agent_mandates')
      .set({ revoked_at: new Date(), revoked_by: user.userId })
      .where('id', '=', row.id)
      .execute();
    const after = mandateView(
      await selectMandates(trx).where('m.id', '=', row.id).executeTakeFirstOrThrow(),
    );
    await appendAudit(trx, user, {
      projectId: null,
      action: 'mandate.revoked',
      objectType: 'agent_mandate',
      objectId: `workspace/mandates/${row.id}`,
      before,
      after,
      requestId: ctx.requestId,
    });
    return after;
  });
}
