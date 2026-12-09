import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import type { HumanActor } from '../actor.ts';
import { appendAudit } from '../audit.ts';
import type { ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type { Database } from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import { createTokenSchema, MAX_TOKEN_DAYS } from '../schemas.ts';
import { base32 } from './agents.ts';
import { iso, isUniqueViolation, parseInput } from './input.ts';

/**
 * Personal API keys (ADR-25, docs/contracts/accounts.md): `shu_<prefix>_<secret>`, stored like
 * agent tokens (prefix + SHA-256 of the secret), expiry at most 365 days, shown once. A key acts
 * as its human with the human's roles; audit entries carry the key id as `actor_token_id`.
 */
export type ApiKeyStatus = 'active' | 'expired' | 'revoked';

export type ApiKeyView = {
  id: string;
  userId: string;
  name: string;
  /** Public lookup part (`shu_<prefix>_…`), safe to show. */
  prefix: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: ApiKeyStatus;
};

/** Returned exactly once on creation; `key` is never stored or shown again. */
export type CreatedApiKey = ApiKeyView & { key: string };

export type CreateApiKeyInput = z.input<typeof createTokenSchema>;

type Trx = Transaction<Database>;
type KeyRow = {
  id: string;
  user_id: string;
  prefix: string;
  name: string;
  created_at: Date;
  expires_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
};

const KEY_RE = /^shu_([a-z2-7]{8})_([A-Za-z0-9_-]{43})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LAST_USED_THROTTLE_MS = 60_000;
const DAY_MS = 86_400_000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** True if the bearer value looks like a personal API key (not an agent token). */
export const isApiKey = (token: string) => token.startsWith('shu_');

function status(k: KeyRow, now = Date.now()): ApiKeyStatus {
  if (k.revoked_at) return 'revoked';
  if (k.expires_at.getTime() <= now) return 'expired';
  return 'active';
}

function view(k: KeyRow): ApiKeyView {
  return {
    id: k.id,
    userId: k.user_id,
    name: k.name,
    prefix: k.prefix,
    createdAt: k.created_at.toISOString(),
    expiresAt: k.expires_at.toISOString(),
    lastUsedAt: iso(k.last_used_at),
    revokedAt: iso(k.revoked_at),
    status: status(k),
  };
}

/** What the audit log keeps about a key: never the secret or its hash. */
const snapshot = (k: KeyRow) => ({
  name: k.name,
  prefix: k.prefix,
  expiresAt: k.expires_at.toISOString(),
  revoked: k.revoked_at !== null,
});

const COLUMNS = [
  'id',
  'user_id',
  'prefix',
  'name',
  'created_at',
  'expires_at',
  'last_used_at',
  'revoked_at',
] as const;

/**
 * Resolves a personal API key to its human. Null for malformed, unknown, revoked or expired keys
 * and for disabled users. Constant-time comparison of the SHA-256; `last_used_at` at most once
 * per minute.
 */
export async function resolveUserApiKey(db: Db, key: string): Promise<HumanActor | null> {
  const m = KEY_RE.exec(key);
  if (!m) return null;
  const [, prefix, secret] = m as unknown as [string, string, string];
  const row = await db
    .selectFrom('user_api_keys as k')
    .innerJoin('users as u', 'u.id', 'k.user_id')
    .select([
      'k.id',
      'k.secret_hash',
      'k.expires_at',
      'k.revoked_at',
      'k.last_used_at',
      'u.id as user_id',
      'u.display_name',
      'u.is_workspace_admin',
      'u.disabled_at',
    ])
    .where('k.prefix', '=', prefix)
    .executeTakeFirst();
  const given = Buffer.from(sha256(secret), 'hex');
  const stored = Buffer.from(row?.secret_hash ?? '0'.repeat(64), 'hex');
  const match = timingSafeEqual(given, stored);
  if (!row || !match) return null;
  const now = Date.now();
  if (row.revoked_at || row.expires_at.getTime() <= now || row.disabled_at) return null;
  if (!row.last_used_at || row.last_used_at.getTime() <= now - LAST_USED_THROTTLE_MS) {
    await db
      .updateTable('user_api_keys')
      .set({ last_used_at: new Date(now) })
      .where('id', '=', row.id)
      .execute();
  }
  return {
    kind: 'human',
    userId: row.user_id,
    displayName: row.display_name,
    isWorkspaceAdmin: row.is_workspace_admin,
    apiKeyId: row.id,
  };
}

function requireHuman(ctx: ServiceContext): HumanActor {
  if (ctx.actor.kind !== 'human') {
    throw new DomainError('FORBIDDEN', 'Agents cannot manage personal API keys.', {
      hint: 'Agents use their own tokens (ADR-6).',
    });
  }
  return ctx.actor;
}

async function audit(
  trx: Trx,
  ctx: ServiceContext,
  action: string,
  k: KeyRow,
  before?: KeyRow,
): Promise<void> {
  await appendAudit(trx, ctx.actor, {
    projectId: null,
    action,
    objectType: 'api_key',
    objectId: `${k.user_id}/${k.id}`,
    before: before ? snapshot(before) : undefined,
    after: snapshot(k),
    requestId: ctx.requestId,
  });
}

export async function listOwnApiKeys(ctx: ServiceContext): Promise<ApiKeyView[]> {
  const me = requireHuman(ctx);
  return listKeys(ctx.db, me.userId);
}

async function listKeys(db: Db, userId: string): Promise<ApiKeyView[]> {
  const rows = await db
    .selectFrom('user_api_keys')
    .select(COLUMNS)
    .where('user_id', '=', userId)
    .orderBy('created_at', 'desc')
    .orderBy('id')
    .execute();
  return rows.map(view);
}

/**
 * Creates a personal API key for the caller (expiry mandatory, at most 365 days). The plaintext
 * is returned once. An API key cannot create further keys.
 */
export async function createOwnApiKey(
  ctx: ServiceContext,
  input: CreateApiKeyInput,
): Promise<CreatedApiKey> {
  const me = requireHuman(ctx);
  if (me.apiKeyId || me.onBehalf) {
    throw new DomainError('FORBIDDEN', 'API keys cannot create API keys.', {
      hint: 'Create keys in the web UI (Konto → API-Schlüssel).',
    });
  }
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
    throw validation(`API keys expire after at most ${MAX_TOKEN_DAYS} days.`, {
      issues: [{ path: 'expiresAt', message: `at most ${MAX_TOKEN_DAYS} days ahead` }],
    });
  }
  for (let attempt = 0; ; attempt++) {
    const prefix = base32(randomBytes(5));
    const secret = randomBytes(32).toString('base64url');
    try {
      return await ctx.db.transaction().execute(async (trx) => {
        const row = await trx
          .insertInto('user_api_keys')
          .values({
            user_id: me.userId,
            prefix,
            secret_hash: sha256(secret),
            name: data.name,
            created_at: new Date(now),
            expires_at: expiresAt,
          })
          .returning(COLUMNS)
          .executeTakeFirstOrThrow();
        await audit(trx, ctx, 'user.api_key_created', row);
        return { ...view(row), key: `shu_${prefix}_${secret}` };
      });
    } catch (e) {
      // Prefix collision (40 bits): retry with a fresh key.
      if (isUniqueViolation(e) && attempt < 3) continue;
      throw e;
    }
  }
}

async function revoke(ctx: ServiceContext, userId: string, keyId: string): Promise<ApiKeyView> {
  const me = requireHuman(ctx);
  if (!UUID.test(keyId)) throw new DomainError('NOT_FOUND', `API key ${keyId} not found`);
  return ctx.db.transaction().execute(async (trx) => {
    const before = await trx
      .selectFrom('user_api_keys')
      .select(COLUMNS)
      .where('id', '=', keyId)
      .where('user_id', '=', userId)
      .forUpdate()
      .executeTakeFirst();
    if (!before) throw new DomainError('NOT_FOUND', `API key ${keyId} not found`);
    if (before.revoked_at) return view(before);
    const after = await trx
      .updateTable('user_api_keys')
      .set({ revoked_at: sql<Date>`now()`, revoked_by: me.userId })
      .where('id', '=', keyId)
      .returning(COLUMNS)
      .executeTakeFirstOrThrow();
    await audit(trx, ctx, 'user.api_key_revoked', after, before);
    return view(after);
  });
}

/** Revokes one of the caller's keys immediately. Idempotent. */
export async function revokeOwnApiKey(ctx: ServiceContext, keyId: string): Promise<ApiKeyView> {
  const me = requireHuman(ctx);
  return revoke(ctx, me.userId, keyId);
}

function requireAdmin(ctx: ServiceContext): HumanActor {
  const me = requireHuman(ctx);
  if (!me.isWorkspaceAdmin) {
    throw new DomainError('FORBIDDEN', 'Only workspace admins can manage the keys of others.');
  }
  return me;
}

async function sameWorkspaceUser(ctx: ServiceContext, admin: HumanActor, userId: string) {
  if (!UUID.test(userId)) throw new DomainError('NOT_FOUND', `User ${userId} not found`);
  const row = await ctx.db
    .selectFrom('users as u')
    .innerJoin('users as a', 'a.workspace_id', 'u.workspace_id')
    .select('u.id')
    .where('u.id', '=', userId)
    .where('a.id', '=', admin.userId)
    .executeTakeFirst();
  if (!row) throw new DomainError('NOT_FOUND', `User ${userId} not found`);
}

/** Keys of any user of the workspace (workspace admins). */
export async function listUserApiKeys(ctx: ServiceContext, userId: string): Promise<ApiKeyView[]> {
  const admin = requireAdmin(ctx);
  await sameWorkspaceUser(ctx, admin, userId);
  return listKeys(ctx.db, userId);
}

/** Revokes any key of a workspace user (workspace admins). Idempotent. */
export async function revokeUserApiKey(
  ctx: ServiceContext,
  userId: string,
  keyId: string,
): Promise<ApiKeyView> {
  const admin = requireAdmin(ctx);
  await sameWorkspaceUser(ctx, admin, userId);
  return revoke(ctx, userId, keyId);
}

/** Revokes all active keys of a user (on disable). Returns the number revoked. */
export async function revokeAllApiKeys(
  trx: Trx,
  userId: string,
  revokedBy: string,
): Promise<number> {
  const r = await trx
    .updateTable('user_api_keys')
    .set({ revoked_at: sql<Date>`now()`, revoked_by: revokedBy })
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  return Number(r.numUpdatedRows);
}
