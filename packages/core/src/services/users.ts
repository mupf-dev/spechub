import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import type { HumanActor } from '../actor.ts';
import type { ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type { UserRow } from '../db/types.ts';
import { DomainError } from '../errors.ts';
import { seedDefaultWorkingAgreement } from './working-agreement.ts';

export type UserView = {
  id: string;
  displayName: string;
  email: string | null;
  isWorkspaceAdmin: boolean;
};

const DEFAULT_WORKSPACE_NAME = 'Default';

/** One workspace per installation (ADR-10); created on first use. */
export async function ensureDefaultWorkspace(db: Db): Promise<{ id: string }> {
  const existing = await db
    .selectFrom('workspaces')
    .select('id')
    .orderBy('created_at')
    .limit(1)
    .executeTakeFirst();
  if (existing) return existing;
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(7461002)`.execute(trx);
    const again = await trx
      .selectFrom('workspaces')
      .select('id')
      .orderBy('created_at')
      .limit(1)
      .executeTakeFirst();
    if (again) return again;
    const created = await trx
      .insertInto('workspaces')
      .values({ name: DEFAULT_WORKSPACE_NAME })
      .returning('id')
      .executeTakeFirstOrThrow();
    // A new workspace starts with the default working agreement (REQ-1.32).
    await seedDefaultWorkingAgreement(trx as unknown as Db);
    return created;
  });
}

/**
 * Creates or refreshes the user behind an OIDC identity (issuer + subject). The user whose
 * email equals `bootstrapAdminEmail` becomes workspace admin; admin rights are never revoked here.
 */
export async function upsertOidcUser(
  db: Db,
  p: {
    issuer: string;
    subject: string;
    email: string | null;
    displayName: string;
    bootstrapAdminEmail?: string | undefined;
  },
): Promise<UserRow> {
  const ws = await ensureDefaultWorkspace(db);
  const isBootstrapAdmin =
    !!p.bootstrapAdminEmail &&
    !!p.email &&
    p.email.trim().toLowerCase() === p.bootstrapAdminEmail.trim().toLowerCase();
  const displayName = p.displayName.trim() || p.email || p.subject;
  const erased = await db
    .selectFrom('users')
    .select('id')
    .where('issuer', '=', p.issuer)
    .where('subject', '=', erasedSubject(p.issuer, p.subject))
    .executeTakeFirst();
  if (erased) {
    throw new DomainError('FORBIDDEN', 'The personal data of this account was erased.', {
      hint: 'Ask a workspace admin to invite you again.',
    });
  }
  return db
    .insertInto('users')
    .values({
      workspace_id: ws.id,
      issuer: p.issuer,
      subject: p.subject,
      email: p.email,
      display_name: displayName,
      is_workspace_admin: isBootstrapAdmin,
      last_login_at: new Date(),
    })
    .onConflict((oc) =>
      oc.columns(['issuer', 'subject']).doUpdateSet({
        email: (eb) => eb.ref('excluded.email'),
        // A name the user corrected in SpecHub wins over the identity provider (REQ-1.38).
        display_name: sql<string>`case when users.display_name_set_by_user then users.display_name else excluded.display_name end`,
        last_login_at: (eb) => eb.ref('excluded.last_login_at'),
        is_workspace_admin: sql<boolean>`users.is_workspace_admin or excluded.is_workspace_admin`,
      }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** One-way marker of an erased OIDC/dev identity (blocks sign-in, reveals nothing; ADR-26). */
export const erasedSubject = (issuer: string, subject: string) =>
  `erased:${createHash('sha256').update(`${issuer}\n${subject}`).digest('hex')}`;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * Creates a session; only the SHA-256 hash of the random token is stored. The user agent is
 * kept (shortened) for the session list (REQ-1.37).
 */
export async function createSession(
  db: Db,
  userId: string,
  ttlHours: number,
  meta: { userAgent?: string | null | undefined } = {},
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlHours * 3600_000);
  // Control characters are dropped (log and UI safety), the length is capped.
  const userAgent =
    Array.from(meta.userAgent ?? '')
      .filter((c) => c >= ' ' && c !== '\u007f')
      .join('')
      .trim()
      .slice(0, 512) || null;
  await db
    .insertInto('sessions')
    .values({
      id_hash: hashToken(token),
      user_id: userId,
      expires_at: expiresAt,
      user_agent: userAgent,
    })
    .execute();
  return { token, expiresAt };
}

/** Resolves a session token; expired or idle sessions are deleted and yield null. */
export async function resolveSession(
  db: Db,
  token: string,
  idleMinutes: number,
): Promise<HumanActor | null> {
  if (!token) return null;
  const idHash = hashToken(token);
  const row = await db
    .selectFrom('sessions')
    .innerJoin('users', 'users.id', 'sessions.user_id')
    .select([
      'sessions.expires_at',
      'sessions.last_seen_at',
      'users.id',
      'users.display_name',
      'users.is_workspace_admin',
      'users.disabled_at',
    ])
    .where('sessions.id_hash', '=', idHash)
    .executeTakeFirst();
  if (!row) return null;
  const now = Date.now();
  if (
    row.disabled_at ||
    row.expires_at.getTime() <= now ||
    row.last_seen_at.getTime() + idleMinutes * 60_000 <= now
  ) {
    await db.deleteFrom('sessions').where('id_hash', '=', idHash).execute();
    return null;
  }
  await db
    .updateTable('sessions')
    .set({ last_seen_at: new Date(now) })
    .where('id_hash', '=', idHash)
    .execute();
  return {
    kind: 'human',
    userId: row.id,
    displayName: row.display_name,
    isWorkspaceAdmin: row.is_workspace_admin,
  };
}

export async function deleteSession(db: Db, token: string): Promise<void> {
  await db.deleteFrom('sessions').where('id_hash', '=', hashToken(token)).execute();
}

/** Human users of the caller's workspace (for member pickers). Agents cannot list users. */
export async function listUsers(ctx: ServiceContext): Promise<UserView[]> {
  if (ctx.actor.kind !== 'human') throw new DomainError('FORBIDDEN', 'Agents cannot list users.');
  const me = await ctx.db
    .selectFrom('users')
    .select('workspace_id')
    .where('id', '=', ctx.actor.userId)
    .executeTakeFirst();
  if (!me) throw new DomainError('UNAUTHENTICATED', 'Unknown user.');
  const rows = await ctx.db
    .selectFrom('users')
    .select(['id', 'display_name', 'email', 'is_workspace_admin'])
    .where('workspace_id', '=', me.workspace_id)
    .orderBy('display_name')
    .orderBy('id')
    .execute();
  return rows.map((r) => ({
    id: r.id,
    displayName: r.display_name,
    email: r.email,
    isWorkspaceAdmin: r.is_workspace_admin,
  }));
}
