import type { Transaction } from 'kysely';
import type { Actor, AgentActor, AgentScope, ProjectRole } from './actor.ts';
import type { Db } from './db/index.ts';
import type { ChatDecisionsMode, Database, ProjectRow } from './db/types.ts';
import { DomainError } from './errors.ts';
import { assertCan, type Membership, type Permission } from './permissions.ts';

export type ServiceContext = { db: Db; actor: Actor; requestId?: string | undefined };

/**
 * Runs fn in a transaction, or in the caller's transaction if `db` already is one. Lets a
 * service run as one step of a larger unit of work (chat decisions, ADR-21) atomically.
 */
export function inTransaction<T>(
  db: Db,
  fn: (trx: Transaction<Database>) => Promise<T>,
): Promise<T> {
  if (db.isTransaction) return fn(db as Transaction<Database>);
  return db.transaction().execute(fn);
}

/**
 * Added to HUMAN_APPROVAL_REQUIRED hints for agents when the project accepts decisions a human
 * took in a chat (REQ-1.29, ADR-21).
 */
export function chatDecisionHint(mode: ChatDecisionsMode): string | null {
  if (mode === 'off') return null;
  return mode === 'delegation'
    ? 'If the human explicitly decided this in your conversation, record it with record_human_decision (REST: POST /api/v1/projects/{key}/chat-decisions), quoting their words verbatim; with an active mandate from that human it takes effect at once.'
    : 'If the human explicitly decided this in your conversation, record it with record_human_decision (REST: POST /api/v1/projects/{key}/chat-decisions), quoting their words verbatim; the human then confirms it in SpecHub.';
}

/** Extends a HUMAN_APPROVAL_REQUIRED error for an agent with the chat-decision hint. */
export function withChatDecisionHint(e: unknown, project: ProjectRow): unknown {
  if (!(e instanceof DomainError) || e.code !== 'HUMAN_APPROVAL_REQUIRED') return e;
  const extra = chatDecisionHint(project.chat_decisions);
  if (extra === null || e.hint?.includes('record_human_decision')) return e;
  return new DomainError(e.code, e.message, {
    hint: e.hint ? `${e.hint} ${extra}` : extra,
    details: e.details,
    permission: e.permission,
  });
}

/**
 * HUMAN_APPROVAL_REQUIRED for an agent, with the chat-decision hint if the agent can see the
 * project and it accepts chat decisions. Used by services that refuse agents before loading
 * the project.
 */
export async function humanOnlyFor(
  ctx: ServiceContext,
  projectKey: string,
  e: DomainError,
): Promise<unknown> {
  if (ctx.actor.kind !== 'agent') return e;
  const project = await ctx.db
    .selectFrom('projects')
    .selectAll()
    .where('key', '=', projectKey)
    .executeTakeFirst();
  if (!project) return e;
  const scope = await agentScopeOf(ctx.db, ctx.actor, project.id);
  return scope ? withChatDecisionHint(e, project) : e;
}

/**
 * Scope of an agent in a project (`agent_project_scopes`, REQ-1.17). Disabled agents have no
 * scope anywhere; token validity is checked when the token is resolved.
 */
export async function agentScopeOf(
  db: Db,
  agent: AgentActor,
  projectId: string,
): Promise<AgentScope | undefined> {
  const row = await db
    .selectFrom('agent_project_scopes as s')
    .innerJoin('agents as a', 'a.id', 's.agent_id')
    .select('s.scope')
    .where('s.agent_id', '=', agent.agentId)
    .where('s.project_id', '=', projectId)
    .where('a.disabled_at', 'is', null)
    .executeTakeFirst();
  return row?.scope;
}

/** The caller's standing in a project: member role (humans) or scope (agents). */
export async function membershipOf(db: Db, actor: Actor, projectId: string): Promise<Membership> {
  if (actor.kind === 'human') {
    const row = await db
      .selectFrom('project_members')
      .select('role')
      .where('project_id', '=', projectId)
      .where('user_id', '=', actor.userId)
      .executeTakeFirst();
    return { role: row?.role as ProjectRole | undefined };
  }
  return { agentScope: await agentScopeOf(db, actor, projectId) };
}

/** Loads a project by key and checks the permission in one step. Unknown and invisible look alike. */
export async function projectFor(
  ctx: ServiceContext,
  key: string,
  perm: Permission,
): Promise<ProjectRow> {
  const project = await ctx.db
    .selectFrom('projects')
    .selectAll()
    .where('key', '=', key)
    .executeTakeFirst();
  if (!project) throw new DomainError('NOT_FOUND', `Project ${key} not found`);
  const m = await membershipOf(ctx.db, ctx.actor, project.id);
  const wsAdmin = ctx.actor.kind === 'human' && ctx.actor.isWorkspaceAdmin;
  try {
    assertCan(ctx.actor, perm, m, wsAdmin);
  } catch (e) {
    throw m.agentScope ? withChatDecisionHint(e, project) : e;
  }
  return project;
}

export function checkVersion(current: number, expected: number | undefined, what: string): void {
  if (expected === undefined) {
    throw new DomainError(
      'PRECONDITION_REQUIRED',
      `${what}: the expected version is required for this change.`,
      {
        hint: 'Send If-Match with the ETag from the last read (REST) or expectedVersion (MCP).',
      },
    );
  }
  if (current !== expected) {
    throw new DomainError(
      'VERSION_MISMATCH',
      `${what} was changed by someone else (version ${current}, expected ${expected}).`,
      {
        hint: 'Reload the object, re-apply your change and retry.',
      },
    );
  }
}
