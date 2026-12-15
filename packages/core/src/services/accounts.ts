import { createHash, randomBytes } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { HumanActor, SystemActor } from '../actor.ts';
import { appendAudit } from '../audit.ts';
import type { ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type { AccountTokenKind, AccountTokenRow, Database, UserRow } from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import {
  assertNewPassword,
  hashPassword,
  needsRehash,
  PASSWORD_MAX_LENGTH,
  verifyPassword,
} from '../passwords.ts';
import { revokeAllApiKeys } from './api-keys.ts';
import { iso, parseInput } from './input.ts';
import { ensureDefaultWorkspace } from './users.ts';

/**
 * Local accounts and user management (ADR-25, docs/contracts/accounts.md): password sign-in
 * with lockout, the one-time first-admin setup, invitations and password resets via one-time
 * links, disabling users and workspace admin rights. Passwords and tokens never reach the
 * audit log or the application log.
 */
export const LOCAL_ISSUER = 'local';
export const DEV_ISSUER = 'dev-login';
export const SETUP_TOKEN_HOURS = 24;
export const INVITE_TOKEN_HOURS = 72;
export const RESET_TOKEN_HOURS = 24;
export const MAX_FAILED_LOGINS = 10;
export const LOCKOUT_MINUTES = 15;

export type UserMethod = 'local' | 'oidc' | 'dev';

export type AdminUserView = {
  id: string;
  displayName: string;
  email: string | null;
  method: UserMethod;
  isWorkspaceAdmin: boolean;
  disabled: boolean;
  /** Local account whose invitation has not been accepted yet (no password set). */
  pending: boolean;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  /** Has a second factor (TOTP or passkey, REQ-1.33). */
  mfa: boolean;
};

/** A one-time link; `token` is returned exactly once and only its SHA-256 is stored. */
export type AccountLink = { token: string; expiresAt: string };

type Trx = Transaction<Database>;

const emailSchema = z.string().trim().toLowerCase().email().max(320);
const nameSchema = z.string().trim().min(1).max(200);
const passwordSchema = z.string().min(1).max(PASSWORD_MAX_LENGTH);
const tokenSchema = z.string().trim().min(16).max(200);

export const localLoginSchema = z.strictObject({ email: emailSchema, password: passwordSchema });
export const setupAdminSchema = z.strictObject({
  token: tokenSchema,
  email: emailSchema,
  displayName: nameSchema,
  password: passwordSchema,
});
export const accountTokenSchema = z.strictObject({ token: tokenSchema });
export const setPasswordSchema = z.strictObject({ token: tokenSchema, password: passwordSchema });
export const changePasswordSchema = z.strictObject({
  currentPassword: passwordSchema,
  newPassword: passwordSchema,
});
export const inviteUserSchema = z.strictObject({ email: emailSchema, displayName: nameSchema });
export const updateUserSchema = z
  .strictObject({
    disabled: z.boolean().optional().describe('Disable (true) or re-enable (false) the user'),
    isWorkspaceAdmin: z.boolean().optional().describe('Grant or revoke workspace admin rights'),
  })
  .refine((v) => v.disabled !== undefined || v.isWorkspaceAdmin !== undefined, {
    message: 'Give disabled and/or isWorkspaceAdmin',
  });

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const newSecret = () => randomBytes(32).toString('base64url');
const HOUR_MS = 3_600_000;

export function userMethod(issuer: string): UserMethod {
  if (issuer === LOCAL_ISSUER) return 'local';
  if (issuer === DEV_ISSUER) return 'dev';
  return 'oidc';
}

export function adminUserView(u: UserRow, mfa = false): AdminUserView {
  const locked = u.locked_until && u.locked_until.getTime() > Date.now() ? u.locked_until : null;
  return {
    id: u.id,
    displayName: u.display_name,
    email: u.email,
    method: userMethod(u.issuer),
    isWorkspaceAdmin: u.is_workspace_admin,
    disabled: u.disabled_at !== null,
    pending: u.issuer === LOCAL_ISSUER && u.password_hash === null,
    lockedUntil: iso(locked),
    lastLoginAt: iso(u.last_login_at),
    createdAt: u.created_at.toISOString(),
    mfa,
  };
}

/** Ids of the given users that have a second factor. */
async function usersWithMfa(db: Db | Trx, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .selectFrom('user_totp')
    .select('user_id')
    .where('user_id', 'in', ids)
    .where('confirmed_at', 'is not', null)
    .union(db.selectFrom('user_passkeys').select('user_id').where('user_id', 'in', ids))
    .execute();
  return new Set(rows.map((r) => r.user_id));
}

/** What the audit log keeps about a user: never the password hash or any token. */
function userSnapshot(u: UserRow) {
  return {
    email: u.email,
    displayName: u.display_name,
    method: userMethod(u.issuer),
    isWorkspaceAdmin: u.is_workspace_admin,
    disabled: u.disabled_at !== null,
  };
}

const humanOf = (u: UserRow): HumanActor => ({
  kind: 'human',
  userId: u.id,
  displayName: u.display_name,
  isWorkspaceAdmin: u.is_workspace_admin,
});

const SYSTEM: SystemActor = { kind: 'system', displayName: 'system' };

async function auditUser(
  trx: Trx,
  actor: HumanActor | SystemActor,
  action: string,
  userId: string,
  after: unknown,
  requestId?: string,
  before?: unknown,
): Promise<void> {
  await appendAudit(trx, actor, {
    projectId: null,
    action,
    objectType: 'user',
    objectId: userId,
    before,
    after,
    requestId,
  });
}

const invalidLink = () =>
  new DomainError('NOT_FOUND', 'This link is invalid, expired or has already been used.', {
    hint: 'Ask a workspace admin for a new link.',
  });

/** Serialises changes to admin rights and disabled state (last-admin protection). */
const lockAdmins = (trx: Trx) => sql`select pg_advisory_xact_lock(7461003)`.execute(trx);

async function issueToken(
  trx: Trx,
  kind: AccountTokenKind,
  userId: string | null,
  createdBy: string | null,
  hours: number,
): Promise<AccountLink & { id: string }> {
  // A new link replaces older unused links of the same user (or the older setup link).
  let del = trx.deleteFrom('account_tokens').where('used_at', 'is', null);
  del = userId ? del.where('user_id', '=', userId) : del.where('kind', '=', 'setup');
  await del.execute();
  const token = newSecret();
  const expiresAt = new Date(Date.now() + hours * HOUR_MS);
  const row = await trx
    .insertInto('account_tokens')
    .values({
      kind,
      token_hash: sha256(token),
      user_id: userId,
      created_by: createdBy,
      expires_at: expiresAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: row.id, token, expiresAt: expiresAt.toISOString() };
}

/** Locks and returns a usable token of one of the kinds, or throws NOT_FOUND. */
async function takeToken(
  trx: Trx,
  token: string,
  kinds: AccountTokenKind[],
): Promise<AccountTokenRow> {
  const row = await trx
    .selectFrom('account_tokens')
    .selectAll()
    .where('token_hash', '=', sha256(token))
    .forUpdate()
    .executeTakeFirst();
  if (!row || !kinds.includes(row.kind) || row.used_at || row.expires_at.getTime() <= Date.now())
    throw invalidLink();
  await trx
    .updateTable('account_tokens')
    .set({ used_at: new Date() })
    .where('id', '=', row.id)
    .execute();
  return row;
}

async function enabledLocalAdminExists(db: Db | Trx): Promise<boolean> {
  const row = await db
    .selectFrom('users')
    .select('id')
    .where('issuer', '=', LOCAL_ISSUER)
    .where('password_hash', 'is not', null)
    .where('is_workspace_admin', '=', true)
    .where('disabled_at', 'is', null)
    .limit(1)
    .executeTakeFirst();
  return !!row;
}

// ---------------------------------------------------------------------------------------------
// First admin

/** True while no enabled workspace admin with a local password exists. */
export async function setupRequired(db: Db): Promise<boolean> {
  return !(await enabledLocalAdminExists(db));
}

/**
 * Creates a one-time setup token (valid 24 h) if no enabled workspace admin with a local password
 * exists; an older unused setup token is replaced. Returns null if no setup is needed.
 */
export async function createSetupTokenIfNeeded(db: Db): Promise<AccountLink | null> {
  await ensureDefaultWorkspace(db);
  return db.transaction().execute(async (trx) => {
    await lockAdmins(trx);
    if (await enabledLocalAdminExists(trx)) return null;
    const t = await issueToken(trx, 'setup', null, null, SETUP_TOKEN_HOURS);
    return { token: t.token, expiresAt: t.expiresAt };
  });
}

/**
 * Finds the user a local account for `email` belongs to: an existing local account, or a
 * dev-login user that is converted on first password set (keeps its memberships). OIDC users
 * cannot become local accounts.
 */
async function localCandidate(db: Db | Trx, email: string): Promise<UserRow | undefined> {
  const rows = await db
    .selectFrom('users')
    .selectAll()
    .where((eb) =>
      eb.or([
        eb.and([eb('issuer', '=', LOCAL_ISSUER), eb('subject', '=', email)]),
        eb.and([eb('issuer', '=', DEV_ISSUER), eb('subject', '=', email)]),
      ]),
    )
    .execute();
  return rows.find((r) => r.issuer === LOCAL_ISSUER) ?? rows[0];
}

/** Turns a user into a local account with the given password hash. */
async function setLocalPassword(trx: Trx, user: UserRow, hash: string): Promise<UserRow> {
  const email = (user.email ?? user.subject).trim().toLowerCase();
  return trx
    .updateTable('users')
    .set({
      issuer: LOCAL_ISSUER,
      subject: email,
      email,
      password_hash: hash,
      password_changed_at: new Date(),
      failed_logins: 0,
      locked_until: null,
    })
    .where('id', '=', user.id)
    .returningAll()
    .executeTakeFirstOrThrow();
}

/**
 * Completes the first-admin setup with the one-time setup token: creates (or converts) the
 * local account and makes it workspace admin. Refused once an enabled local admin exists.
 */
export async function completeSetup(
  db: Db,
  input: z.input<typeof setupAdminSchema>,
  requestId?: string,
): Promise<UserRow> {
  const data = parseInput(setupAdminSchema, input);
  await assertNewPassword(db, data.password, data.email);
  const hash = await hashPassword(data.password);
  const ws = await ensureDefaultWorkspace(db);
  return db.transaction().execute(async (trx) => {
    await lockAdmins(trx);
    await takeToken(trx, data.token, ['setup']);
    if (await enabledLocalAdminExists(trx)) {
      throw new DomainError('CONFLICT', 'The first admin has already been set up.', {
        hint: 'Sign in, or ask a workspace admin for an invitation.',
      });
    }
    const existing = await localCandidate(trx, data.email);
    let user: UserRow;
    if (existing) {
      user = await setLocalPassword(trx, existing, hash);
      user = await trx
        .updateTable('users')
        .set({ is_workspace_admin: true, disabled_at: null, display_name: data.displayName })
        .where('id', '=', user.id)
        .returningAll()
        .executeTakeFirstOrThrow();
    } else {
      user = await trx
        .insertInto('users')
        .values({
          workspace_id: ws.id,
          issuer: LOCAL_ISSUER,
          subject: data.email,
          email: data.email,
          display_name: data.displayName,
          is_workspace_admin: true,
          password_hash: hash,
          password_changed_at: new Date(),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    }
    await trx.deleteFrom('sessions').where('user_id', '=', user.id).execute();
    await auditUser(
      trx,
      humanOf(user),
      'user.setup_completed',
      user.id,
      userSnapshot(user),
      requestId,
    );
    return user;
  });
}

/**
 * Operator command (CLI `create-admin`): creates a local workspace admin, or makes an existing
 * local or dev-login user admin, and returns a one-time link to set the password.
 */
export async function createAdminAccount(
  db: Db,
  input: { email: string; displayName: string },
): Promise<{ user: AdminUserView; link: AccountLink; created: boolean }> {
  const data = parseInput(inviteUserSchema, input);
  const ws = await ensureDefaultWorkspace(db);
  return db.transaction().execute(async (trx) => {
    await lockAdmins(trx);
    const other = await trx
      .selectFrom('users')
      .select('issuer')
      .where('email', '=', data.email)
      .where('issuer', 'not in', [LOCAL_ISSUER, DEV_ISSUER])
      .executeTakeFirst();
    let user = await localCandidate(trx, data.email);
    if (!user && other) {
      throw new DomainError('CONFLICT', `${data.email} signs in via OIDC.`, {
        hint: 'OIDC users become workspace admin via BOOTSTRAP_ADMIN_EMAIL or the user management.',
      });
    }
    const created = !user;
    const before = user ? userSnapshot(user) : undefined;
    if (user) {
      user = await trx
        .updateTable('users')
        .set({ is_workspace_admin: true, disabled_at: null })
        .where('id', '=', user.id)
        .returningAll()
        .executeTakeFirstOrThrow();
    } else {
      user = await trx
        .insertInto('users')
        .values({
          workspace_id: ws.id,
          issuer: LOCAL_ISSUER,
          subject: data.email,
          email: data.email,
          display_name: data.displayName,
          is_workspace_admin: true,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    }
    const kind = user.issuer === LOCAL_ISSUER && user.password_hash ? 'reset' : 'invite';
    const t = await issueToken(trx, kind, user.id, null, INVITE_TOKEN_HOURS);
    await auditUser(
      trx,
      SYSTEM,
      'user.admin_created',
      user.id,
      { ...userSnapshot(user), link: { id: t.id, kind, expiresAt: t.expiresAt } },
      undefined,
      before,
    );
    return { user: adminUserView(user), link: { token: t.token, expiresAt: t.expiresAt }, created };
  });
}

// ---------------------------------------------------------------------------------------------
// Sign-in

/**
 * Counts a failed sign-in (wrong password or second factor); after MAX_FAILED_LOGINS the account
 * is locked for LOCKOUT_MINUTES (audit `user.locked`). Returns true if this failure locked it.
 */
export async function registerFailedLogin(trx: Trx, userId: string): Promise<boolean> {
  const row = await trx
    .updateTable('users')
    .set({ failed_logins: sql<number>`failed_logins + 1` })
    .where('id', '=', userId)
    .returning(['failed_logins'])
    .executeTakeFirstOrThrow();
  if (row.failed_logins >= MAX_FAILED_LOGINS) {
    const until = new Date(Date.now() + LOCKOUT_MINUTES * 60_000);
    await trx
      .updateTable('users')
      .set({ failed_logins: 0, locked_until: until })
      .where('id', '=', userId)
      .execute();
    await auditUser(trx, SYSTEM, 'user.locked', userId, {
      lockedUntil: until.toISOString(),
      failedLogins: row.failed_logins,
    });
    return true;
  }
  return false;
}

/** A confirmed TOTP or at least one passkey (REQ-1.33). */
export async function hasSecondFactor(db: Db | Trx, userId: string): Promise<boolean> {
  const row = await db
    .selectFrom('user_totp')
    .select('user_id')
    .where('user_id', '=', userId)
    .where('confirmed_at', 'is not', null)
    .unionAll(db.selectFrom('user_passkeys').select('user_id').where('user_id', '=', userId))
    .limit(1)
    .executeTakeFirst();
  return !!row;
}

/**
 * Why a local sign-in failed, for the security event `auth.failed` (REQ-1.37); never shown to
 * the client. `lockedNow`: this failure locked the account (event `account.locked`).
 */
export type LoginFailure = {
  reason: 'unknown_user' | 'wrong_password' | 'locked' | 'disabled';
  userId?: string;
  lockedNow?: boolean;
};

const loginFailed = (failure: LoginFailure) =>
  new DomainError('UNAUTHENTICATED', 'Sign-in failed: e-mail or password is wrong.', {
    hint: `Check e-mail and password. After ${MAX_FAILED_LOGINS} failed attempts the account is locked for ${LOCKOUT_MINUTES} minutes.`,
    details: { loginFailure: failure },
  });

/** The internal failure info of a `loginLocal` error, if any (server-side logging only). */
export function loginFailureOf(err: unknown): LoginFailure | null {
  if (!(err instanceof DomainError) || err.code !== 'UNAUTHENTICATED') return null;
  const d = err.details as { loginFailure?: LoginFailure } | undefined;
  return d?.loginFailure ?? null;
}

/**
 * Password sign-in. Unknown users, wrong passwords, locked and disabled accounts all yield the
 * same UNAUTHENTICATED error; a dummy hash is verified for unknown users (timing). After
 * MAX_FAILED_LOGINS failures the account is locked for LOCKOUT_MINUTES. A hash with older scrypt
 * parameters is replaced by one with the current parameters (REQ-1.34, AC-1.34.1).
 */
export async function loginLocal(
  db: Db,
  input: z.input<typeof localLoginSchema>,
): Promise<UserRow> {
  const data = parseInput(localLoginSchema, input);
  const user = await db
    .selectFrom('users')
    .selectAll()
    .where('issuer', '=', LOCAL_ISSUER)
    .where('subject', '=', data.email)
    .executeTakeFirst();
  const ok = await verifyPassword(data.password, user?.password_hash ?? null);
  if (!user) throw loginFailed({ reason: 'unknown_user' });
  const now = Date.now();
  if (user.locked_until && user.locked_until.getTime() > now)
    throw loginFailed({ reason: 'locked', userId: user.id });
  if (!ok) {
    const lockedNow = await db.transaction().execute((trx) => registerFailedLogin(trx, user.id));
    throw loginFailed({ reason: 'wrong_password', userId: user.id, lockedNow });
  }
  if (user.disabled_at) throw loginFailed({ reason: 'disabled', userId: user.id });
  // With a second factor the sign-in is not complete yet: the failure counter keeps counting
  // until the factor is verified (REQ-1.33), so a known password cannot reset it.
  const signedIn = (await hasSecondFactor(db, user.id))
    ? user
    : await db
        .updateTable('users')
        .set({ failed_logins: 0, locked_until: null, last_login_at: new Date(now) })
        .where('id', '=', user.id)
        .returningAll()
        .executeTakeFirstOrThrow();
  if (!needsRehash(user.password_hash)) return signedIn;
  // Upgrade the hash to the current parameters; skipped if the password changed meanwhile.
  const upgraded = await db
    .updateTable('users')
    .set({ password_hash: await hashPassword(data.password) })
    .where('id', '=', user.id)
    .where('password_hash', '=', user.password_hash)
    .returningAll()
    .executeTakeFirst();
  return upgraded ?? signedIn;
}

// ---------------------------------------------------------------------------------------------
// One-time links

/** What a one-time link is for (shown on the page before the password is set). */
export async function inspectAccountToken(
  db: Db,
  token: string,
): Promise<{ kind: AccountTokenKind; email: string | null; displayName: string | null } | null> {
  const parsed = tokenSchema.safeParse(token);
  if (!parsed.success) return null;
  const row = await db
    .selectFrom('account_tokens as t')
    .leftJoin('users as u', 'u.id', 't.user_id')
    .select(['t.kind', 't.used_at', 't.expires_at', 'u.email', 'u.display_name', 'u.disabled_at'])
    .where('t.token_hash', '=', sha256(parsed.data))
    .executeTakeFirst();
  if (!row || row.used_at || row.expires_at.getTime() <= Date.now() || row.disabled_at) return null;
  return { kind: row.kind, email: row.email, displayName: row.display_name };
}

/**
 * Sets the password with an invitation or reset link (single use). Converts dev-login users to
 * local accounts, ends all sessions of the user and returns the user for a new session.
 */
export async function setPasswordWithToken(
  db: Db,
  input: z.input<typeof setPasswordSchema>,
  requestId?: string,
): Promise<UserRow> {
  const data = parseInput(setPasswordSchema, input);
  // Validate the link before hashing, so policy errors do not burn it.
  const info = await inspectAccountToken(db, data.token);
  if (!info || info.kind === 'setup') throw invalidLink();
  await assertNewPassword(db, data.password, info.email);
  const hash = await hashPassword(data.password);
  return db.transaction().execute(async (trx) => {
    const t = await takeToken(trx, data.token, ['invite', 'reset']);
    const before = await trx
      .selectFrom('users')
      .selectAll()
      .where('id', '=', t.user_id!)
      .forUpdate()
      .executeTakeFirst();
    if (!before || before.disabled_at) throw invalidLink();
    if (before.issuer !== LOCAL_ISSUER && before.issuer !== DEV_ISSUER) throw invalidLink();
    const clash = await trx
      .selectFrom('users')
      .select('id')
      .where('issuer', '=', LOCAL_ISSUER)
      .where('subject', '=', (before.email ?? before.subject).toLowerCase())
      .where('id', '!=', before.id)
      .executeTakeFirst();
    if (clash) {
      throw new DomainError('CONFLICT', 'A local account with this e-mail already exists.', {
        hint: 'Ask a workspace admin to reset the password of that account instead.',
      });
    }
    const user = await setLocalPassword(trx, before, hash);
    await trx.deleteFrom('sessions').where('user_id', '=', user.id).execute();
    await auditUser(
      trx,
      humanOf(user),
      t.kind === 'invite' ? 'user.invitation_accepted' : 'user.password_reset',
      user.id,
      { ...userSnapshot(user), link: { id: t.id, kind: t.kind } },
      requestId,
      before.issuer !== user.issuer ? userSnapshot(before) : undefined,
    );
    return user;
  });
}

// ---------------------------------------------------------------------------------------------
// Own account

async function loadSelf(db: Db | Trx, actor: HumanActor): Promise<UserRow> {
  const u = await db
    .selectFrom('users')
    .selectAll()
    .where('id', '=', actor.userId)
    .executeTakeFirst();
  if (!u) throw new DomainError('UNAUTHENTICATED', 'Unknown user.');
  return u;
}

function requireHumanActor(ctx: ServiceContext, what: string): HumanActor {
  if (ctx.actor.kind !== 'human') throw new DomainError('FORBIDDEN', `Agents cannot ${what}.`);
  return ctx.actor;
}

/**
 * Changes the caller's own password (local accounts). Other sessions of the user are ended;
 * the session `keepSessionToken` stays signed in.
 */
export async function changeOwnPassword(
  ctx: ServiceContext,
  input: z.input<typeof changePasswordSchema>,
  keepSessionToken?: string,
): Promise<{ endedSessions: number }> {
  const me = requireHumanActor(ctx, 'change passwords');
  const data = parseInput(changePasswordSchema, input);
  const user = await loadSelf(ctx.db, me);
  if (user.issuer !== LOCAL_ISSUER || !user.password_hash) {
    throw new DomainError('INVALID_TRANSITION', 'Only local accounts have a password.', {
      hint: 'Your account signs in via the identity provider.',
    });
  }
  if (!(await verifyPassword(data.currentPassword, user.password_hash))) {
    throw validation('The current password is wrong.', {
      issues: [{ path: 'currentPassword', message: 'wrong password' }],
    });
  }
  await assertNewPassword(ctx.db, data.newPassword, user.email);
  const hash = await hashPassword(data.newPassword);
  return ctx.db.transaction().execute(async (trx) => {
    await trx
      .updateTable('users')
      .set({ password_hash: hash, password_changed_at: new Date(), failed_logins: 0 })
      .where('id', '=', user.id)
      .execute();
    const ended = await endSessions(trx, user.id, keepSessionToken);
    await auditUser(
      trx,
      me,
      'user.password_changed',
      user.id,
      { endedSessions: ended },
      ctx.requestId,
    );
    return { endedSessions: ended };
  });
}

async function endSessions(trx: Trx, userId: string, keepToken?: string): Promise<number> {
  let q = trx.deleteFrom('sessions').where('user_id', '=', userId);
  if (keepToken) q = q.where('id_hash', '!=', sha256(keepToken));
  const r = await q.executeTakeFirst();
  return Number(r.numDeletedRows);
}

/** Signs out all other sessions of the caller. */
export async function logoutOtherSessions(
  ctx: ServiceContext,
  keepSessionToken: string | undefined,
): Promise<{ endedSessions: number }> {
  const me = requireHumanActor(ctx, 'manage sessions');
  return ctx.db.transaction().execute(async (trx) => {
    const ended = await endSessions(trx, me.userId, keepSessionToken);
    await auditUser(
      trx,
      me,
      'user.sessions_ended',
      me.userId,
      { endedSessions: ended },
      ctx.requestId,
    );
    return { endedSessions: ended };
  });
}

// ---------------------------------------------------------------------------------------------
// User management (workspace admins)

function requireWorkspaceAdmin(ctx: ServiceContext): HumanActor {
  const me = requireHumanActor(ctx, 'manage users');
  if (!me.isWorkspaceAdmin) {
    throw new DomainError('FORBIDDEN', 'Only workspace admins can manage users.', {
      hint: 'Ask a workspace admin.',
    });
  }
  return me;
}

async function workspaceUser(db: Db | Trx, admin: HumanActor, id: string, lock = false) {
  const self = await loadSelf(db, admin);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new DomainError('NOT_FOUND', `User ${id} not found`);
  let q = db
    .selectFrom('users')
    .selectAll()
    .where('id', '=', id)
    .where('workspace_id', '=', self.workspace_id);
  if (lock) q = q.forUpdate();
  const u = await q.executeTakeFirst();
  if (!u) throw new DomainError('NOT_FOUND', `User ${id} not found`);
  return u;
}

export async function listWorkspaceUsers(ctx: ServiceContext): Promise<AdminUserView[]> {
  const admin = requireWorkspaceAdmin(ctx);
  const self = await loadSelf(ctx.db, admin);
  const rows = await ctx.db
    .selectFrom('users')
    .selectAll()
    .where('workspace_id', '=', self.workspace_id)
    .orderBy('display_name')
    .orderBy('id')
    .execute();
  const mfa = await usersWithMfa(
    ctx.db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => adminUserView(r, mfa.has(r.id)));
}

/**
 * Invites a user by e-mail: creates a pending local account (or picks the dev-login user with
 * that e-mail, converted on acceptance) and returns a one-time invitation link (72 h).
 */
export async function inviteUser(
  ctx: ServiceContext,
  input: z.input<typeof inviteUserSchema>,
): Promise<{ user: AdminUserView; link: AccountLink }> {
  const admin = requireWorkspaceAdmin(ctx);
  const data = parseInput(inviteUserSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    const self = await loadSelf(trx, admin);
    const existing = await trx
      .selectFrom('users')
      .selectAll()
      .where('email', '=', data.email)
      .where('workspace_id', '=', self.workspace_id)
      .execute();
    const local = existing.find((u) => u.issuer === LOCAL_ISSUER);
    if (local) {
      throw new DomainError('CONFLICT', `${data.email} already has a local account.`, {
        hint: 'Use "reset password" to send that user a new link.',
      });
    }
    const dev = existing.find((u) => u.issuer === DEV_ISSUER);
    if (!dev && existing.length > 0) {
      throw new DomainError('CONFLICT', `${data.email} already signs in via OIDC.`);
    }
    const user =
      dev ??
      (await trx
        .insertInto('users')
        .values({
          workspace_id: self.workspace_id,
          issuer: LOCAL_ISSUER,
          subject: data.email,
          email: data.email,
          display_name: data.displayName,
        })
        .returningAll()
        .executeTakeFirstOrThrow());
    const t = await issueToken(trx, 'invite', user.id, admin.userId, INVITE_TOKEN_HOURS);
    await auditUser(
      trx,
      admin,
      'user.invited',
      user.id,
      { ...userSnapshot(user), link: { id: t.id, kind: 'invite', expiresAt: t.expiresAt } },
      ctx.requestId,
    );
    return { user: adminUserView(user), link: { token: t.token, expiresAt: t.expiresAt } };
  });
}

/** One-time link to (re)set the password of a local or dev-login user (24 h; 72 h if pending). */
export async function createPasswordResetLink(
  ctx: ServiceContext,
  userId: string,
): Promise<AccountLink> {
  const admin = requireWorkspaceAdmin(ctx);
  return ctx.db.transaction().execute(async (trx) => {
    const u = await workspaceUser(trx, admin, userId, true);
    if (u.issuer !== LOCAL_ISSUER && u.issuer !== DEV_ISSUER) {
      throw new DomainError('INVALID_TRANSITION', 'This user signs in via OIDC.', {
        hint: 'Passwords of OIDC users are managed by the identity provider.',
      });
    }
    const pending = u.issuer !== LOCAL_ISSUER || u.password_hash === null;
    const kind = pending ? 'invite' : 'reset';
    const t = await issueToken(
      trx,
      kind,
      u.id,
      admin.userId,
      pending ? INVITE_TOKEN_HOURS : RESET_TOKEN_HOURS,
    );
    await auditUser(
      trx,
      admin,
      'user.password_link_created',
      u.id,
      { ...userSnapshot(u), link: { id: t.id, kind, expiresAt: t.expiresAt } },
      ctx.requestId,
    );
    return { token: t.token, expiresAt: t.expiresAt };
  });
}

/**
 * Disables or re-enables a user and grants or revokes workspace admin rights. Disabling ends
 * all sessions (and revokes personal API keys). The last enabled workspace admin can neither
 * lose admin rights nor be disabled; admins cannot disable themselves.
 */
export async function updateWorkspaceUser(
  ctx: ServiceContext,
  userId: string,
  input: z.input<typeof updateUserSchema>,
): Promise<AdminUserView> {
  const admin = requireWorkspaceAdmin(ctx);
  const data = parseInput(updateUserSchema, input);
  return ctx.db.transaction().execute(async (trx) => {
    await lockAdmins(trx);
    const before = await workspaceUser(trx, admin, userId, true);
    const disable = data.disabled === true && before.disabled_at === null;
    const enable = data.disabled === false && before.disabled_at !== null;
    const grant = data.isWorkspaceAdmin === true && !before.is_workspace_admin;
    const revoke = data.isWorkspaceAdmin === false && before.is_workspace_admin;
    if (disable && before.id === admin.userId) {
      throw new DomainError('INVALID_TRANSITION', 'You cannot disable your own account.', {
        hint: 'Ask another workspace admin.',
      });
    }
    if ((disable || revoke) && before.is_workspace_admin && before.disabled_at === null) {
      const others = await trx
        .selectFrom('users')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('workspace_id', '=', before.workspace_id)
        .where('is_workspace_admin', '=', true)
        .where('disabled_at', 'is', null)
        .where('id', '!=', before.id)
        .executeTakeFirstOrThrow();
      if (Number(others.n) === 0) {
        throw new DomainError('INVALID_TRANSITION', 'The last workspace admin must stay admin.', {
          hint: 'Make another user workspace admin first.',
        });
      }
    }
    const mfa = await hasSecondFactor(trx, before.id);
    if (!disable && !enable && !grant && !revoke) return adminUserView(before, mfa);
    const after = await trx
      .updateTable('users')
      .set({
        ...(disable && { disabled_at: new Date() }),
        ...(enable && { disabled_at: null, failed_logins: 0, locked_until: null }),
        ...((grant || revoke) && { is_workspace_admin: grant }),
      })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    if (disable) {
      await trx.deleteFrom('sessions').where('user_id', '=', before.id).execute();
      await trx
        .deleteFrom('account_tokens')
        .where('user_id', '=', before.id)
        .where('used_at', 'is', null)
        .execute();
      await revokeAllApiKeys(trx, before.id, admin.userId);
    }
    const actions = [
      disable && 'user.disabled',
      enable && 'user.enabled',
      grant && 'user.admin_granted',
      revoke && 'user.admin_revoked',
    ].filter((a): a is string => typeof a === 'string');
    for (const action of actions) {
      await auditUser(
        trx,
        admin,
        action,
        before.id,
        userSnapshot(after),
        ctx.requestId,
        userSnapshot(before),
      );
    }
    return adminUserView(after, mfa);
  });
}
