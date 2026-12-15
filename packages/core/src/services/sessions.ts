import { createHash } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { HumanActor } from '../actor.ts';
import { appendAudit } from '../audit.ts';
import type { ServiceContext } from '../context.ts';
import type { Database } from '../db/types.ts';
import { DomainError } from '../errors.ts';

/**
 * Session management (REQ-1.37, ASVS V7.4.5, V7.5.2): users see their active sessions and end
 * single ones; workspace admins end all sessions of a user or of all users. Every ending is
 * audited (`user.sessions_ended`, `workspace.sessions_ended`). Sessions are identified by their
 * public id; the cookie token and its hash are never returned.
 */
export type SessionView = {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent: string | null;
  /** The session of this request. */
  current: boolean;
};

type Trx = Transaction<Database>;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireHuman(ctx: ServiceContext): HumanActor {
  if (ctx.actor.kind !== 'human') throw new DomainError('FORBIDDEN', 'Agents have no sessions.');
  return ctx.actor;
}

function requireWorkspaceAdmin(ctx: ServiceContext): HumanActor {
  const me = requireHuman(ctx);
  if (!me.isWorkspaceAdmin) {
    throw new DomainError('FORBIDDEN', 'Only workspace admins can end sessions of other users.', {
      hint: 'Ask a workspace admin.',
    });
  }
  return me;
}

async function auditSessionsEnded(
  trx: Trx,
  actor: HumanActor,
  userId: string,
  after: Record<string, unknown>,
  requestId: string | undefined,
): Promise<void> {
  await appendAudit(trx, actor, {
    projectId: null,
    action: 'user.sessions_ended',
    objectType: 'user',
    objectId: userId,
    after,
    requestId,
  });
}

/** The caller's active sessions, newest activity first; `current` marks this request's one. */
export async function listOwnSessions(
  ctx: ServiceContext,
  currentToken: string | undefined,
): Promise<SessionView[]> {
  const me = requireHuman(ctx);
  const rows = await ctx.db
    .selectFrom('sessions')
    .select(['id', 'id_hash', 'created_at', 'last_seen_at', 'expires_at', 'user_agent'])
    .where('user_id', '=', me.userId)
    .where('expires_at', '>', new Date())
    .orderBy('last_seen_at', 'desc')
    .orderBy('id')
    .execute();
  const current = currentToken ? sha256(currentToken) : null;
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.created_at.toISOString(),
    lastSeenAt: r.last_seen_at.toISOString(),
    expiresAt: r.expires_at.toISOString(),
    userAgent: r.user_agent,
    current: r.id_hash === current,
  }));
}

/** Ends one of the caller's sessions (also the current one: that is a sign-out). */
export async function endOwnSession(
  ctx: ServiceContext,
  sessionId: string,
): Promise<{ endedSessions: number }> {
  const me = requireHuman(ctx);
  const notFound = new DomainError('NOT_FOUND', `Session ${sessionId} not found`, {
    hint: 'Reload the session list; the session may have ended already.',
  });
  if (!UUID.test(sessionId)) throw notFound;
  return ctx.db.transaction().execute(async (trx) => {
    const r = await trx
      .deleteFrom('sessions')
      .where('id', '=', sessionId)
      .where('user_id', '=', me.userId)
      .executeTakeFirst();
    if (Number(r.numDeletedRows) === 0) throw notFound;
    await auditSessionsEnded(trx, me, me.userId, { endedSessions: 1, sessionId }, ctx.requestId);
    return { endedSessions: 1 };
  });
}

/**
 * Workspace admins: ends all sessions of a user of the workspace. For the admin's own account
 * the session of this request (`keepToken`) stays.
 */
export async function endUserSessions(
  ctx: ServiceContext,
  userId: string,
  keepToken?: string,
): Promise<{ endedSessions: number }> {
  const admin = requireWorkspaceAdmin(ctx);
  if (!UUID.test(userId)) throw new DomainError('NOT_FOUND', `User ${userId} not found`);
  return ctx.db.transaction().execute(async (trx) => {
    const self = await trx
      .selectFrom('users')
      .select('workspace_id')
      .where('id', '=', admin.userId)
      .executeTakeFirstOrThrow();
    const target = await trx
      .selectFrom('users')
      .select('id')
      .where('id', '=', userId)
      .where('workspace_id', '=', self.workspace_id)
      .executeTakeFirst();
    if (!target) throw new DomainError('NOT_FOUND', `User ${userId} not found`);
    let q = trx.deleteFrom('sessions').where('user_id', '=', userId);
    if (keepToken && userId === admin.userId) q = q.where('id_hash', '!=', sha256(keepToken));
    const r = await q.executeTakeFirst();
    const ended = Number(r.numDeletedRows);
    await auditSessionsEnded(
      trx,
      admin,
      userId,
      { endedSessions: ended, by: 'workspace_admin' },
      ctx.requestId,
    );
    return { endedSessions: ended };
  });
}

/**
 * Workspace admins: ends the sessions of all users of the workspace (e.g. after an incident),
 * except the session of this request (`keepToken`).
 */
export async function endAllSessions(
  ctx: ServiceContext,
  keepToken?: string,
): Promise<{ endedSessions: number }> {
  const admin = requireWorkspaceAdmin(ctx);
  return ctx.db.transaction().execute(async (trx) => {
    const self = await trx
      .selectFrom('users')
      .select('workspace_id')
      .where('id', '=', admin.userId)
      .executeTakeFirstOrThrow();
    let q = trx
      .deleteFrom('sessions')
      .where('user_id', 'in', (eb) =>
        eb.selectFrom('users').select('id').where('workspace_id', '=', self.workspace_id),
      );
    if (keepToken) q = q.where('id_hash', '!=', sha256(keepToken));
    const r = await q.executeTakeFirst();
    const ended = Number(r.numDeletedRows);
    await appendAudit(trx, admin, {
      projectId: null,
      action: 'workspace.sessions_ended',
      objectType: 'workspace',
      objectId: self.workspace_id,
      after: { endedSessions: ended },
      requestId: ctx.requestId,
    });
    return { endedSessions: ended };
  });
}
