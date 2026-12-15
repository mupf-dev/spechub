import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import type { AgentActor, AgentScope, HumanActor, ProjectRole } from '../actor.ts';
import { appendAudit } from '../audit.ts';
import { projectFor, type ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type { AgentRow, AgentTokenRow, Database, ProjectRow, WorkspaceRole } from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import {
  agentScopeSchema,
  createAgentSchema,
  createTokenSchema,
  MAX_TOKEN_DAYS,
  updateAgentSchema,
} from '../schemas.ts';
import { agentCatalogScopes, type AgentCatalogScopeView } from './catalogs.ts';
import { iso, isUniqueViolation, parseInput } from './input.ts';
import { isComplianceManager, workspaceRolesOf } from './workspace.ts';

/**
 * Agents, their project scopes and bearer tokens (REQ-1.17, ADR-6, docs/contracts/phase5.md).
 * Agents live at workspace level; workspace admins manage all of them, project admins those
 * they created or that hold a scope in a project they administer. Agents never manage agents.
 */
export type AgentScopeView = { project: string; scope: AgentScope };

export type AgentView = {
  id: string;
  name: string;
  description: string;
  createdBy: string;
  createdAt: string;
  disabled: boolean;
  disabledAt: string | null;
  /** Scopes in projects the caller can see. */
  scopes: AgentScopeView[];
  /** Catalog scopes (REQ-2.16); `catalog` null = all catalogs. */
  catalogScopes: AgentCatalogScopeView[];
};

export type AgentTokenStatus = 'active' | 'expired' | 'revoked';

export type AgentTokenView = {
  id: string;
  agentId: string;
  name: string;
  /** Public lookup part of the token (`sh_<prefix>_…`), safe to show. */
  prefix: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: AgentTokenStatus;
};

/** Returned exactly once on creation; `token` is never stored or shown again. */
export type CreatedAgentToken = AgentTokenView & { token: string };

export type AgentScopeChange = { agent: string; project: string; scope: AgentScope | null };

export type MeView =
  | {
      kind: 'human';
      id: string;
      displayName: string;
      email: string | null;
      isWorkspaceAdmin: boolean;
      projects: { project: string; role: ProjectRole }[];
      /** Workspace roles, e.g. compliance_manager (ADR-17). */
      workspaceRoles: WorkspaceRole[];
    }
  | {
      kind: 'agent';
      id: string;
      name: string;
      tokenId: string;
      tokenExpiresAt: string | null;
      scopes: AgentScopeView[];
      catalogScopes: AgentCatalogScopeView[];
    };

export type CreateAgentInput = z.input<typeof createAgentSchema>;
export type UpdateAgentInput = z.input<typeof updateAgentSchema>;
export type CreateTokenInput = z.input<typeof createTokenSchema>;

type Trx = Transaction<Database>;
type Exec = Db | Trx;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
/** `sh_<prefix>_<secret>`: prefix 8 base32 chars, secret 32 random bytes base64url (43 chars). */
const TOKEN_RE = /^sh_([a-z2-7]{8})_([A-Za-z0-9_-]{43})$/;
const LAST_USED_THROTTLE_MS = 60_000;
const DAY_MS = 86_400_000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function base32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function newToken(): { prefix: string; secret: string; token: string } {
  const prefix = base32(randomBytes(5)); // 40 bits -> exactly 8 characters
  const secret = randomBytes(32).toString('base64url');
  return { prefix, secret, token: `sh_${prefix}_${secret}` };
}

function tokenStatus(t: AgentTokenRow, now = Date.now()): AgentTokenStatus {
  if (t.revoked_at) return 'revoked';
  if (t.expires_at.getTime() <= now) return 'expired';
  return 'active';
}

function tokenView(t: AgentTokenRow): AgentTokenView {
  return {
    id: t.id,
    agentId: t.agent_id,
    name: t.name,
    prefix: t.prefix,
    createdBy: t.created_by,
    createdAt: t.created_at.toISOString(),
    expiresAt: t.expires_at.toISOString(),
    lastUsedAt: iso(t.last_used_at),
    revokedAt: iso(t.revoked_at),
    status: tokenStatus(t),
  };
}

// ---------------------------------------------------------------------------------------------
// Token resolution (REST bearer, MCP)

/**
 * Resolves a bearer token to its agent. Null for malformed, unknown, revoked or expired tokens
 * and for disabled agents. The secret is compared in constant time against its SHA-256;
 * `last_used_at` is written at most once per minute.
 */
export async function resolveAgentToken(db: Db, token: string): Promise<AgentActor | null> {
  const m = TOKEN_RE.exec(token);
  if (!m) return null;
  const [, prefix, secret] = m as unknown as [string, string, string];
  const row = await db
    .selectFrom('agent_tokens as t')
    .innerJoin('agents as a', 'a.id', 't.agent_id')
    .select([
      't.id',
      't.agent_id',
      't.secret_hash',
      't.expires_at',
      't.revoked_at',
      't.last_used_at',
      'a.name',
      'a.disabled_at',
    ])
    .where('t.prefix', '=', prefix)
    .executeTakeFirst();
  const given = Buffer.from(sha256(secret), 'hex');
  const stored = Buffer.from(row?.secret_hash ?? '0'.repeat(64), 'hex');
  const match = given.length === stored.length && timingSafeEqual(given, stored);
  if (!row || !match) return null;
  const now = Date.now();
  if (row.revoked_at || row.expires_at.getTime() <= now || row.disabled_at) return null;
  if (!row.last_used_at || row.last_used_at.getTime() <= now - LAST_USED_THROTTLE_MS) {
    await db
      .updateTable('agent_tokens')
      .set({ last_used_at: new Date(now) })
      .where('id', '=', row.id)
      .where((eb) =>
        eb.or([
          eb('last_used_at', 'is', null),
          eb('last_used_at', '<=', new Date(now - LAST_USED_THROTTLE_MS)),
        ]),
      )
      .execute();
  }
  return { kind: 'agent', agentId: row.agent_id, tokenId: row.id, displayName: row.name };
}

// ---------------------------------------------------------------------------------------------
// Helpers

function requireHuman(ctx: ServiceContext, what: string): HumanActor {
  if (ctx.actor.kind !== 'human') {
    throw new DomainError('FORBIDDEN', `Agents cannot ${what}.`, {
      hint: 'Agents and tokens are managed by humans (workspace or project admins).',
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

const agentNotFound = (id: string) => new DomainError('NOT_FOUND', `Agent ${id} not found`);

async function loadAgent(db: Exec, workspaceId: string, id: string, lock = false) {
  if (!UUID.test(id)) throw agentNotFound(id);
  const row = await db
    .selectFrom('agents')
    .selectAll()
    .where('id', '=', id)
    .where('workspace_id', '=', workspaceId)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();
  if (!row) throw agentNotFound(id);
  return row;
}

/** Projects in which `userId` holds the given roles. */
function projectsWithRole(db: Exec, userId: string, roles: ProjectRole[]) {
  return db
    .selectFrom('project_members')
    .select('project_id')
    .where('user_id', '=', userId)
    .where('role', 'in', roles);
}

async function canManage(db: Exec, user: HumanActor, agent: AgentRow): Promise<boolean> {
  if (user.isWorkspaceAdmin || agent.created_by === user.userId) return true;
  const hit = await db
    .selectFrom('agent_project_scopes')
    .select('agent_id')
    .where('agent_id', '=', agent.id)
    .where('project_id', 'in', projectsWithRole(db, user.userId, ['admin']))
    .executeTakeFirst();
  return hit !== undefined;
}

async function canSee(db: Exec, user: HumanActor, agent: AgentRow): Promise<boolean> {
  if (await canManage(db, user, agent)) return true;
  // Compliance managers see every agent of the workspace to grant catalog scopes (phase 7).
  if (await isComplianceManager(db, user.userId)) return true;
  const hit = await db
    .selectFrom('agent_project_scopes')
    .select('agent_id')
    .where('agent_id', '=', agent.id)
    .where(
      'project_id',
      'in',
      projectsWithRole(db, user.userId, ['admin', 'maintainer', 'contributor', 'reader']),
    )
    .executeTakeFirst();
  if (hit !== undefined) return true;
  // Unassigned agents are visible to project admins, who may give them a scope.
  const [anyScope, isAdmin] = await Promise.all([
    db
      .selectFrom('agent_project_scopes')
      .select('agent_id')
      .where('agent_id', '=', agent.id)
      .executeTakeFirst(),
    db
      .selectFrom('project_members')
      .select('user_id')
      .where('user_id', '=', user.userId)
      .where('role', '=', 'admin')
      .executeTakeFirst(),
  ]);
  return anyScope === undefined && isAdmin !== undefined;
}

/** Loads an agent the caller may manage; invisible agents look like unknown ones. */
async function manageableAgent(ctx: ServiceContext, user: HumanActor, id: string, lock = false) {
  const workspaceId = await workspaceOf(ctx.db, user.userId);
  const agent = await loadAgent(ctx.db, workspaceId, id, lock);
  if (await canManage(ctx.db, user, agent)) return agent;
  if (await canSee(ctx.db, user, agent)) {
    throw new DomainError('FORBIDDEN', 'You cannot manage this agent.', {
      hint: 'Agents are managed by workspace admins, their creator and admins of projects the agent works in.',
    });
  }
  throw agentNotFound(id);
}

/** Scopes of the agents, restricted to projects the user can see. */
async function scopesOf(
  db: Exec,
  user: HumanActor,
  agentIds: string[],
): Promise<Map<string, AgentScopeView[]>> {
  const out = new Map<string, AgentScopeView[]>();
  if (agentIds.length === 0) return out;
  const rows = await db
    .selectFrom('agent_project_scopes as s')
    .innerJoin('projects as p', 'p.id', 's.project_id')
    .select(['s.agent_id', 's.scope', 'p.key'])
    .where('s.agent_id', 'in', agentIds)
    .$if(!user.isWorkspaceAdmin, (q) =>
      q.where(
        's.project_id',
        'in',
        projectsWithRole(db, user.userId, ['admin', 'maintainer', 'contributor', 'reader']),
      ),
    )
    .orderBy('p.key')
    .execute();
  for (const r of rows) {
    const list = out.get(r.agent_id) ?? [];
    list.push({ project: r.key, scope: r.scope });
    out.set(r.agent_id, list);
  }
  return out;
}

function agentView(
  a: AgentRow,
  scopes: AgentScopeView[],
  catalogScopes: AgentCatalogScopeView[],
): AgentView {
  return {
    id: a.id,
    name: a.name,
    description: a.description,
    createdBy: a.created_by,
    createdAt: a.created_at.toISOString(),
    disabled: a.disabled_at !== null,
    disabledAt: iso(a.disabled_at),
    scopes,
    catalogScopes,
  };
}

async function viewOf(db: Exec, user: HumanActor, a: AgentRow): Promise<AgentView> {
  const catalogScopes = await agentCatalogScopes(db, [a.id]);
  return agentView(
    a,
    (await scopesOf(db, user, [a.id])).get(a.id) ?? [],
    catalogScopes.get(a.id) ?? [],
  );
}

const snapshot = (a: AgentRow) => ({
  id: a.id,
  name: a.name,
  description: a.description,
  disabled: a.disabled_at !== null,
});

function tokenSnapshot(t: AgentTokenRow) {
  const { lastUsedAt: _l, status: _s, ...rest } = tokenView(t);
  return rest;
}

async function auditAgent(
  ctx: ServiceContext,
  trx: Trx,
  e: {
    projectId?: string | null;
    action: string;
    objectType: 'agent' | 'agent_scope' | 'agent_token';
    objectId: string;
    before?: unknown;
    after?: unknown;
  },
): Promise<void> {
  await appendAudit(trx, ctx.actor, {
    projectId: e.projectId ?? null,
    action: e.action,
    objectType: e.objectType,
    objectId: e.objectId,
    before: e.before,
    after: e.after,
    requestId: ctx.requestId,
  });
}

// ---------------------------------------------------------------------------------------------
// Agents

/**
 * Creates an agent. Workspace admins may create agents without a project; project admins must
 * name a project they administer, in which the agent gets `scope` (default `read`).
 */
export async function createAgent(
  ctx: ServiceContext,
  input: CreateAgentInput,
): Promise<AgentView> {
  const user = requireHuman(ctx, 'create agents');
  const data = parseInput(createAgentSchema, input);
  if (data.scope !== undefined && data.project === undefined) {
    throw validation('scope requires project.', {
      issues: [{ path: 'scope', message: 'scope requires project' }],
    });
  }
  let project: ProjectRow | null = null;
  if (data.project !== undefined) {
    project = await projectFor(ctx, data.project, 'project.admin');
  } else if (!user.isWorkspaceAdmin) {
    throw new DomainError('FORBIDDEN', 'Only workspace admins create agents without a project.', {
      hint: 'Give `project` (a project you administer); the agent gets a scope there.',
    });
  }
  const workspaceId = await workspaceOf(ctx.db, user.userId);
  return ctx.db.transaction().execute(async (trx) => {
    const a = await trx
      .insertInto('agents')
      .values({
        workspace_id: workspaceId,
        name: data.name,
        description: data.description,
        created_by: user.userId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await auditAgent(ctx, trx, {
      projectId: project?.id ?? null,
      action: 'agent.created',
      objectType: 'agent',
      objectId: a.id,
      after: snapshot(a),
    });
    if (project) {
      const scope = data.scope ?? 'read';
      await trx
        .insertInto('agent_project_scopes')
        .values({ agent_id: a.id, project_id: project.id, scope })
        .execute();
      await auditAgent(ctx, trx, {
        projectId: project.id,
        action: 'agent.scope_set',
        objectType: 'agent_scope',
        objectId: `${project.key}/${a.id}`,
        before: null,
        after: { agent: a.id, project: project.key, scope },
      });
    }
    return viewOf(trx, user, a);
  });
}

/**
 * Agents visible to the caller. With `project`: the agents holding a scope in that project
 * (any member may list them). Without: all agents of the workspace for workspace admins,
 * otherwise the agents the caller can see (created by them or scoped in their projects).
 */
export async function listAgents(
  ctx: ServiceContext,
  opts: { project?: string; includeDisabled?: boolean } = {},
): Promise<AgentView[]> {
  const user = requireHuman(ctx, 'list agents');
  const workspaceId = await workspaceOf(ctx.db, user.userId);
  const project = opts.project ? await projectFor(ctx, opts.project, 'project.read') : null;
  const complianceManager = await isComplianceManager(ctx.db, user.userId);
  const memberOf = projectsWithRole(ctx.db, user.userId, [
    'admin',
    'maintainer',
    'contributor',
    'reader',
  ]);
  const rows = await ctx.db
    .selectFrom('agents as a')
    .selectAll('a')
    .where('a.workspace_id', '=', workspaceId)
    .$if(opts.includeDisabled === false, (q) => q.where('a.disabled_at', 'is', null))
    .$if(project !== null, (q) =>
      q.where(({ exists, selectFrom }) =>
        exists(
          selectFrom('agent_project_scopes as s')
            .select('s.agent_id')
            .whereRef('s.agent_id', '=', 'a.id')
            .where('s.project_id', '=', project!.id),
        ),
      ),
    )
    .$if(project === null && !user.isWorkspaceAdmin && !complianceManager, (q) =>
      q.where(({ or, and, eb, exists, not, selectFrom }) =>
        or([
          eb('a.created_by', '=', user.userId),
          exists(
            selectFrom('agent_project_scopes as s')
              .select('s.agent_id')
              .whereRef('s.agent_id', '=', 'a.id')
              .where('s.project_id', 'in', memberOf),
          ),
          // Project admins also see unassigned agents, so they can give them a scope.
          and([
            exists(
              selectFrom('project_members as pm')
                .select('pm.user_id')
                .where('pm.user_id', '=', user.userId)
                .where('pm.role', '=', 'admin'),
            ),
            not(
              exists(
                selectFrom('agent_project_scopes as s2')
                  .select('s2.agent_id')
                  .whereRef('s2.agent_id', '=', 'a.id'),
              ),
            ),
          ]),
        ]),
      ),
    )
    .orderBy('a.name')
    .orderBy('a.id')
    .execute();
  const scopes = await scopesOf(
    ctx.db,
    user,
    rows.map((r) => r.id),
  );
  const catalogScopes = await agentCatalogScopes(
    ctx.db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => agentView(r, scopes.get(r.id) ?? [], catalogScopes.get(r.id) ?? []));
}

export async function getAgent(ctx: ServiceContext, id: string): Promise<AgentView> {
  const user = requireHuman(ctx, 'read agents');
  const workspaceId = await workspaceOf(ctx.db, user.userId);
  const agent = await loadAgent(ctx.db, workspaceId, id);
  if (!(await canSee(ctx.db, user, agent))) throw agentNotFound(id);
  return viewOf(ctx.db, user, agent);
}

export async function updateAgent(
  ctx: ServiceContext,
  id: string,
  input: UpdateAgentInput,
): Promise<AgentView> {
  const user = requireHuman(ctx, 'change agents');
  const data = parseInput(updateAgentSchema, input);
  await manageableAgent(ctx, user, id);
  return ctx.db.transaction().execute(async (trx) => {
    let current = await loadAgent(trx, await workspaceOf(trx, user.userId), id, true);
    const patch: { name?: string; description?: string; disabled_at?: Date | null } = {};
    if (data.name !== undefined && data.name !== current.name) patch.name = data.name;
    if (data.description !== undefined && data.description !== current.description)
      patch.description = data.description;
    // Re-enabling counts as an update; disabling is audited separately as agent.disabled.
    if (data.disabled === false && current.disabled_at) patch.disabled_at = null;
    if (Object.keys(patch).length > 0) {
      const after = await trx
        .updateTable('agents')
        .set(patch)
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await auditAgent(ctx, trx, {
        action: 'agent.updated',
        objectType: 'agent',
        objectId: id,
        before: snapshot(current),
        after: snapshot(after),
      });
      current = after;
    }
    if (data.disabled === true) current = await disableInTrx(ctx, trx, current);
    return viewOf(trx, user, current);
  });
}

async function disableInTrx(ctx: ServiceContext, trx: Trx, before: AgentRow): Promise<AgentRow> {
  if (before.disabled_at) return before;
  const after = await trx
    .updateTable('agents')
    .set({ disabled_at: new Date() })
    .where('id', '=', before.id)
    .returningAll()
    .executeTakeFirstOrThrow();
  await auditAgent(ctx, trx, {
    action: 'agent.disabled',
    objectType: 'agent',
    objectId: before.id,
    before: snapshot(before),
    after: snapshot(after),
  });
  return after;
}

/** Disables an agent: all its tokens stop working immediately. Idempotent. */
export async function disableAgent(ctx: ServiceContext, id: string): Promise<AgentView> {
  const user = requireHuman(ctx, 'disable agents');
  await manageableAgent(ctx, user, id);
  return ctx.db.transaction().execute(async (trx) => {
    const before = await loadAgent(trx, await workspaceOf(trx, user.userId), id, true);
    return viewOf(trx, user, await disableInTrx(ctx, trx, before));
  });
}

/**
 * Sets (`scope`) or removes (`null`) the scope of an agent in a project. Project admins only
 * (workspace admins too). Audited as `agent.scope_set` with before/after.
 */
export async function setAgentScope(
  ctx: ServiceContext,
  projectKey: string,
  agentId: string,
  scope: AgentScope | null,
): Promise<AgentScopeChange> {
  const user = requireHuman(ctx, 'change agent scopes');
  const project = await projectFor(ctx, projectKey, 'project.admin');
  if (scope !== null) parseInput(agentScopeSchema, scope);
  const workspaceId = await workspaceOf(ctx.db, user.userId);
  return ctx.db.transaction().execute(async (trx) => {
    const agent = await loadAgent(trx, workspaceId, agentId, true);
    if (scope !== null && agent.disabled_at) {
      throw new DomainError('INVALID_TRANSITION', `Agent ${agent.name} is disabled.`, {
        hint: 'Create a new agent instead; disabled agents stay disabled.',
      });
    }
    const current = await trx
      .selectFrom('agent_project_scopes')
      .select('scope')
      .where('agent_id', '=', agentId)
      .where('project_id', '=', project.id)
      .executeTakeFirst();
    const before = current?.scope ?? null;
    if (before === scope) return { agent: agentId, project: project.key, scope };
    if (scope === null) {
      await trx
        .deleteFrom('agent_project_scopes')
        .where('agent_id', '=', agentId)
        .where('project_id', '=', project.id)
        .execute();
    } else {
      await trx
        .insertInto('agent_project_scopes')
        .values({ agent_id: agentId, project_id: project.id, scope })
        .onConflict((oc) => oc.columns(['agent_id', 'project_id']).doUpdateSet({ scope }))
        .execute();
    }
    await auditAgent(ctx, trx, {
      projectId: project.id,
      action: 'agent.scope_set',
      objectType: 'agent_scope',
      objectId: `${project.key}/${agentId}`,
      before: before === null ? null : { agent: agentId, project: project.key, scope: before },
      after: scope === null ? null : { agent: agentId, project: project.key, scope },
    });
    return { agent: agentId, project: project.key, scope };
  });
}

// ---------------------------------------------------------------------------------------------
// Tokens

export async function listAgentTokens(
  ctx: ServiceContext,
  agentId: string,
): Promise<AgentTokenView[]> {
  const user = requireHuman(ctx, 'list tokens');
  await manageableAgent(ctx, user, agentId);
  const rows = await ctx.db
    .selectFrom('agent_tokens')
    .selectAll()
    .where('agent_id', '=', agentId)
    .orderBy('created_at', 'desc')
    .orderBy('id')
    .execute();
  return rows.map(tokenView);
}

/**
 * Creates a token for an agent. Expiry is mandatory (at most 365 days). The plaintext token is
 * returned exactly once; only SHA-256 of its secret is stored.
 */
export async function createAgentToken(
  ctx: ServiceContext,
  agentId: string,
  input: CreateTokenInput,
): Promise<CreatedAgentToken> {
  const user = requireHuman(ctx, 'create tokens');
  const data = parseInput(createTokenSchema, input);
  const now = Date.now();
  const expiresAt =
    data.expiresInDays !== undefined
      ? new Date(now + data.expiresInDays * DAY_MS)
      : new Date(data.expiresAt!);
  if (expiresAt.getTime() <= now + 60_000) {
    throw validation('expiresAt must lie in the future.', {
      issues: [{ path: 'expiresAt', message: 'must lie in the future' }],
    });
  }
  if (expiresAt.getTime() > now + MAX_TOKEN_DAYS * DAY_MS) {
    throw validation(`Tokens expire after at most ${MAX_TOKEN_DAYS} days.`, {
      issues: [{ path: 'expiresAt', message: `at most ${MAX_TOKEN_DAYS} days ahead` }],
    });
  }
  await manageableAgent(ctx, user, agentId);
  for (let attempt = 0; ; attempt++) {
    const t = newToken();
    try {
      return await ctx.db.transaction().execute(async (trx) => {
        const agent = await loadAgent(trx, await workspaceOf(trx, user.userId), agentId, true);
        if (agent.disabled_at) {
          throw new DomainError('INVALID_TRANSITION', `Agent ${agent.name} is disabled.`, {
            hint: 'Disabled agents cannot get tokens.',
          });
        }
        const row = await trx
          .insertInto('agent_tokens')
          .values({
            agent_id: agentId,
            prefix: t.prefix,
            secret_hash: sha256(t.secret),
            name: data.name,
            created_by: user.userId,
            created_at: new Date(now),
            expires_at: expiresAt,
          })
          .returningAll()
          .executeTakeFirstOrThrow();
        await auditAgent(ctx, trx, {
          action: 'agent.token_created',
          objectType: 'agent_token',
          objectId: `${agentId}/${row.id}`,
          after: tokenSnapshot(row),
        });
        return { ...tokenView(row), token: t.token };
      });
    } catch (e) {
      // Prefix collision (40 bits): retry with a fresh token.
      if (isUniqueViolation(e) && attempt < 3) continue;
      throw e;
    }
  }
}

/** Revokes a token immediately. Idempotent. */
export async function revokeAgentToken(
  ctx: ServiceContext,
  agentId: string,
  tokenId: string,
): Promise<AgentTokenView> {
  const user = requireHuman(ctx, 'revoke tokens');
  await manageableAgent(ctx, user, agentId);
  if (!UUID.test(tokenId)) throw new DomainError('NOT_FOUND', `Token ${tokenId} not found`);
  return ctx.db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom('agent_tokens')
      .selectAll()
      .where('id', '=', tokenId)
      .where('agent_id', '=', agentId)
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw new DomainError('NOT_FOUND', `Token ${tokenId} not found`);
    if (before.revoked_at) return tokenView(before);
    const after = await trx
      .updateTable('agent_tokens')
      .set({ revoked_at: sql<Date>`now()` })
      .where('id', '=', tokenId)
      .returningAll()
      .executeTakeFirstOrThrow();
    await auditAgent(ctx, trx, {
      action: 'agent.token_revoked',
      objectType: 'agent_token',
      objectId: `${agentId}/${tokenId}`,
      before: tokenSnapshot(before),
      after: tokenSnapshot(after),
    });
    return tokenView(after);
  });
}

// ---------------------------------------------------------------------------------------------
// Identity

/** The caller: a human with project roles, or an agent with its token and project scopes. */
export async function getMe(ctx: ServiceContext): Promise<MeView> {
  const actor = ctx.actor;
  if (actor.kind === 'human') {
    const u = await ctx.db
      .selectFrom('users')
      .select(['id', 'display_name', 'email', 'is_workspace_admin'])
      .where('id', '=', actor.userId)
      .executeTakeFirst();
    if (!u) throw new DomainError('UNAUTHENTICATED', 'Unknown user.');
    const roles = await ctx.db
      .selectFrom('project_members as m')
      .innerJoin('projects as p', 'p.id', 'm.project_id')
      .select(['p.key', 'm.role'])
      .where('m.user_id', '=', actor.userId)
      .orderBy('p.key')
      .execute();
    return {
      kind: 'human',
      id: u.id,
      displayName: u.display_name,
      email: u.email,
      isWorkspaceAdmin: u.is_workspace_admin,
      projects: roles.map((r) => ({ project: r.key, role: r.role })),
      workspaceRoles: await workspaceRolesOf(ctx.db, u.id),
    };
  }
  const agent = await ctx.db
    .selectFrom('agents')
    .select(['id', 'name', 'disabled_at'])
    .where('id', '=', actor.agentId)
    .executeTakeFirst();
  const token = await ctx.db
    .selectFrom('agent_tokens')
    .select('expires_at')
    .where('id', '=', actor.tokenId)
    .executeTakeFirst();
  const scopes = agent?.disabled_at
    ? []
    : await ctx.db
        .selectFrom('agent_project_scopes as s')
        .innerJoin('projects as p', 'p.id', 's.project_id')
        .select(['p.key', 's.scope'])
        .where('s.agent_id', '=', actor.agentId)
        .orderBy('p.key')
        .execute();
  return {
    kind: 'agent',
    id: actor.agentId,
    name: agent?.name ?? actor.displayName,
    tokenId: actor.tokenId,
    tokenExpiresAt: iso(token?.expires_at ?? null),
    scopes: scopes.map((s) => ({ project: s.key, scope: s.scope })),
    catalogScopes: agent?.disabled_at
      ? []
      : ((await agentCatalogScopes(ctx.db, [actor.agentId])).get(actor.agentId) ?? []),
  };
}

/** Name of an agent with a `propose` scope in the project (task assignment), else undefined. */
export async function proposeAgentName(
  db: Exec,
  projectId: string,
  agentId: string,
): Promise<string | undefined> {
  if (!UUID.test(agentId)) return undefined;
  const row = await db
    .selectFrom('agent_project_scopes as s')
    .innerJoin('agents as a', 'a.id', 's.agent_id')
    .select('a.name')
    .where('s.agent_id', '=', agentId)
    .where('s.project_id', '=', projectId)
    .where('s.scope', '=', 'propose')
    .where('a.disabled_at', 'is', null)
    .executeTakeFirst();
  return row?.name;
}
