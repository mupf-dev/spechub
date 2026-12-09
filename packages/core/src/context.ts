import type { Actor, AgentActor, AgentScope, ProjectRole } from './actor.ts';
import type { Db } from './db/index.ts';
import type { ProjectRow } from './db/types.ts';
import { DomainError } from './errors.ts';
import { assertCan, type Membership, type Permission } from './permissions.ts';

export type ServiceContext = { db: Db; actor: Actor; requestId?: string | undefined };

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
  assertCan(ctx.actor, perm, m, wsAdmin);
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
