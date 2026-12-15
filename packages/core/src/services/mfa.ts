import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomInt,
} from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { HumanActor, SystemActor } from '../actor.ts';
import { appendAudit } from '../audit.ts';
import type { ServiceContext } from '../context.ts';
import type { Db } from '../db/index.ts';
import type {
  Database,
  MfaChallengePurpose,
  MfaChallengeRow,
  MfaRequired,
  UserPasskeyRow,
  UserRow,
} from '../db/types.ts';
import { DomainError, validation } from '../errors.ts';
import { verifyPassword } from '../passwords.ts';
import { base32Encode, newTotpSecret, otpauthUri, verifyTotp } from '../totp.ts';
import {
  DEV_ISSUER,
  hasSecondFactor,
  LOCAL_ISSUER,
  LOCKOUT_MINUTES,
  registerFailedLogin,
} from './accounts.ts';
import { iso, parseInput } from './input.ts';

/**
 * Second factor for local accounts (REQ-1.33, ADR-34): TOTP (RFC 6238), WebAuthn passkeys and
 * recovery codes; the workspace setting `mfaRequired`; the second sign-in step and the forced
 * enrolment after the password; re-authentication within REAUTH_MINUTES for sensitive changes;
 * the `amr`/`acr` check for OIDC. Secrets (TOTP seeds, codes, challenges) never reach the audit
 * log or the application log.
 */
export const REAUTH_MINUTES = 5;
export const CHALLENGE_MINUTES = 10;
/** Wrong codes per sign-in challenge before the password has to be entered again. */
export const MAX_CHALLENGE_ATTEMPTS = 5;
export const RECOVERY_CODE_COUNT = 10;
export const PASSKEY_NAME_MAX = 100;
const TOTP_ISSUER = 'SpecHub';

export type SecondFactorMethod = 'totp' | 'passkey' | 'recovery';

/** Pending second step after the password; `token` goes into an httpOnly cookie only. */
export type SecondFactorStep = {
  next: 'verify' | 'enrol';
  methods: SecondFactorMethod[];
  token: string;
  expiresAt: string;
};

export type PasskeyView = {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  deviceType: 'singleDevice' | 'multiDevice';
  backedUp: boolean;
};

export type MfaStatusView = {
  /** The workspace requires a second factor for this user. */
  required: boolean;
  workspaceSetting: MfaRequired;
  /** Only local accounts manage factors in SpecHub (OIDC: at the identity provider). */
  available: boolean;
  totp: { enabled: boolean; confirmedAt: string | null };
  passkeys: PasskeyView[];
  recoveryCodes: { remaining: number; createdAt: string | null };
  /** Last authentication of this session and until when sensitive changes are allowed. */
  authenticatedAt: string | null;
  reauthUntil: string | null;
};

export type TotpEnrolment = { secret: string; uri: string };

type Trx = Transaction<Database>;
type Exec = Db | Trx;

// ---------------------------------------------------------------------------------------------
// Configuration

type Settings = { key: Buffer; rpId: string; origin: string };
let settings: Settings | null = null;

/**
 * Called once at startup (buildApp). `secretKey` is MFA_SECRET_KEY or, without it,
 * SESSION_SECRET; the AES key for TOTP secrets is derived with HKDF-SHA-256. The WebAuthn relying
 * party id and origin come from PUBLIC_URL.
 */
export function configureMfa(s: { secretKey: string; publicUrl: string }): void {
  const url = new URL(s.publicUrl);
  settings = {
    key: Buffer.from(hkdfSync('sha256', s.secretKey, 'spechub', 'mfa-totp-secret-v1', 32)),
    rpId: url.hostname,
    origin: url.origin,
  };
}

function cfg(): Settings {
  if (!settings) {
    throw new DomainError('NOT_CONFIGURED', 'Second factors are not configured on this server.', {
      hint: 'The server must call configureMfa at startup.',
    });
  }
  return settings;
}

/** AES-256-GCM, bound to the user id (AAD). Format `v1.<iv>.<tag>.<ciphertext>` (base64url). */
export function encryptTotpSecret(secret: Uint8Array, userId: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', cfg().key, iv);
  c.setAAD(Buffer.from(userId));
  const ct = Buffer.concat([c.update(secret), c.final()]);
  return ['v1', iv, c.getAuthTag(), ct]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

export function decryptTotpSecret(stored: string, userId: string): Buffer {
  const [v, iv, tag, ct] = stored.split('.');
  if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('unknown secret format');
  const d = createDecipheriv('aes-256-gcm', cfg().key, Buffer.from(iv, 'base64url'));
  d.setAAD(Buffer.from(userId));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]);
}

// ---------------------------------------------------------------------------------------------
// Helpers

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const SYSTEM: SystemActor = { kind: 'system', displayName: 'system' };
const humanOf = (u: UserRow): HumanActor => ({
  kind: 'human',
  userId: u.id,
  displayName: u.display_name,
  isWorkspaceAdmin: u.is_workspace_admin,
});

async function audit(
  trx: Trx,
  actor: HumanActor | SystemActor,
  action: string,
  userId: string,
  after: unknown,
  requestId?: string,
): Promise<void> {
  await appendAudit(trx, actor, {
    projectId: null,
    action,
    objectType: 'user',
    objectId: userId,
    after,
    requestId,
  });
}

/** Whether the workspace setting requires a second factor for this user (local accounts only). */
export function mfaRequiredFor(
  setting: MfaRequired,
  user: Pick<UserRow, 'issuer' | 'is_workspace_admin'>,
): boolean {
  if (user.issuer !== LOCAL_ISSUER) return false;
  return setting === 'all' || (setting === 'admins' && user.is_workspace_admin);
}

async function workspaceSetting(db: Exec, workspaceId: string): Promise<MfaRequired> {
  const ws = await db
    .selectFrom('workspaces')
    .select('mfa_required')
    .where('id', '=', workspaceId)
    .executeTakeFirst();
  return ws?.mfa_required ?? 'off';
}

async function factorsOf(db: Exec, userId: string) {
  const [totp, passkeys, recovery] = await Promise.all([
    db
      .selectFrom('user_totp')
      .select(['confirmed_at'])
      .where('user_id', '=', userId)
      .where('confirmed_at', 'is not', null)
      .executeTakeFirst(),
    db
      .selectFrom('user_passkeys')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('user_id', '=', userId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom('user_recovery_codes')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('user_id', '=', userId)
      .where('used_at', 'is', null)
      .executeTakeFirstOrThrow(),
  ]);
  return { totp: !!totp, passkeys: Number(passkeys.n), recovery: Number(recovery.n) };
}

async function loadUser(db: Exec, userId: string, lock = false): Promise<UserRow> {
  const u = await db
    .selectFrom('users')
    .selectAll()
    .where('id', '=', userId)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();
  if (!u) throw new DomainError('UNAUTHENTICATED', 'Unknown user.');
  return u;
}

function requireHuman(ctx: ServiceContext): HumanActor {
  if (ctx.actor.kind !== 'human') {
    throw new DomainError('FORBIDDEN', 'Agents have no second factor.');
  }
  return ctx.actor;
}

function requireLocal(user: UserRow): void {
  if (user.issuer !== LOCAL_ISSUER) {
    throw new DomainError(
      'INVALID_TRANSITION',
      'Only local accounts have a second factor in SpecHub.',
      {
        hint: 'Your account signs in via the identity provider; set up multi-factor authentication there.',
      },
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Recovery codes

const RC_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/** 16 characters from a 32-character alphabet (80 bits), shown as `xxxx-xxxx-xxxx-xxxx`. */
function newRecoveryCode(): string {
  let s = '';
  for (let i = 0; i < 16; i++) s += RC_ALPHABET[randomInt(RC_ALPHABET.length)];
  return s.match(/.{4}/g)!.join('-');
}

export const normalizeRecoveryCode = (code: string): string =>
  code.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Replaces all recovery codes of the user; the plain codes are returned once. */
async function issueRecoveryCodes(trx: Trx, userId: string): Promise<string[]> {
  await trx.deleteFrom('user_recovery_codes').where('user_id', '=', userId).execute();
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  await trx
    .insertInto('user_recovery_codes')
    .values(codes.map((c) => ({ user_id: userId, code_hash: sha256(normalizeRecoveryCode(c)) })))
    .execute();
  return codes;
}

/** Recovery codes for the first factor of a user (none exist yet); null otherwise. */
async function recoveryCodesForFirstFactor(trx: Trx, userId: string): Promise<string[] | null> {
  const f = await factorsOf(trx, userId);
  return f.recovery > 0 ? null : issueRecoveryCodes(trx, userId);
}

// ---------------------------------------------------------------------------------------------
// Second sign-in step (challenge in an httpOnly cookie)

const challengeInvalid = () =>
  new DomainError('UNAUTHENTICATED', 'The sign-in has expired. Sign in again.', {
    hint: 'Enter e-mail and password again.',
  });

async function issueChallenge(
  db: Exec,
  userId: string,
  purpose: MfaChallengePurpose,
  withToken: boolean,
): Promise<{ id: string; token: string | null; expiresAt: Date }> {
  await db
    .deleteFrom('mfa_challenges')
    .where('user_id', '=', userId)
    .where('purpose', '=', purpose)
    .execute();
  // Expired rows of any user are removed on the way.
  await db.deleteFrom('mfa_challenges').where('expires_at', '<', new Date()).execute();
  const token = withToken ? randomBytes(32).toString('base64url') : null;
  const expiresAt = new Date(Date.now() + CHALLENGE_MINUTES * 60_000);
  const row = await db
    .insertInto('mfa_challenges')
    .values({
      user_id: userId,
      purpose,
      token_hash: token ? sha256(token) : null,
      expires_at: expiresAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { id: row.id, token, expiresAt };
}

/**
 * Decides what follows a verified password (or invitation/reset link, or setup): null when a
 * session may start; otherwise a challenge for the second factor (`verify`), or for the forced
 * enrolment when the workspace requires a factor the user does not have yet (`enrol`). A
 * password reset therefore never bypasses the second factor.
 */
export async function beginSecondFactor(db: Db, user: UserRow): Promise<SecondFactorStep | null> {
  if (user.issuer !== LOCAL_ISSUER) return null;
  const f = await factorsOf(db, user.id);
  let next: SecondFactorStep['next'];
  let methods: SecondFactorMethod[];
  if (f.totp || f.passkeys > 0) {
    next = 'verify';
    methods = [
      ...(f.totp ? (['totp'] as const) : []),
      ...(f.passkeys > 0 ? (['passkey'] as const) : []),
      ...(f.recovery > 0 ? (['recovery'] as const) : []),
    ];
  } else if (mfaRequiredFor(await workspaceSetting(db, user.workspace_id), user)) {
    next = 'enrol';
    methods = ['totp', 'passkey'];
  } else {
    return null;
  }
  const c = await issueChallenge(db, user.id, next === 'verify' ? 'login' : 'enrol', true);
  return { next, methods, token: c.token!, expiresAt: c.expiresAt.toISOString() };
}

type Pending = { ch: MfaChallengeRow; user: UserRow };

/** The pending challenge behind a cookie token, or UNAUTHENTICATED. */
async function pending(db: Exec, token: string | undefined, purpose: 'login' | 'enrol') {
  if (!token || token.length > 200) throw challengeInvalid();
  const ch = await db
    .selectFrom('mfa_challenges')
    .selectAll()
    .where('token_hash', '=', sha256(token))
    .executeTakeFirst();
  if (!ch || ch.purpose !== purpose || ch.expires_at.getTime() <= Date.now()) {
    throw challengeInvalid();
  }
  const user = await loadUser(db, ch.user_id);
  if (user.disabled_at || (user.locked_until && user.locked_until.getTime() > Date.now())) {
    throw challengeInvalid();
  }
  return { ch, user } satisfies Pending;
}

/** Which step a pending challenge is in (to resume the second step after a reload). */
export async function pendingSecondFactor(
  db: Db,
  token: string | undefined,
): Promise<Omit<SecondFactorStep, 'token'> | null> {
  if (!token || token.length > 200) return null;
  const ch = await db
    .selectFrom('mfa_challenges')
    .selectAll()
    .where('token_hash', '=', sha256(token))
    .executeTakeFirst();
  if (!ch || ch.expires_at.getTime() <= Date.now()) return null;
  if (ch.purpose === 'enrol') {
    return { next: 'enrol', methods: ['totp', 'passkey'], expiresAt: ch.expires_at.toISOString() };
  }
  if (ch.purpose !== 'login') return null;
  const f = await factorsOf(db, ch.user_id);
  return {
    next: 'verify',
    methods: [
      ...(f.totp ? (['totp'] as const) : []),
      ...(f.passkeys > 0 ? (['passkey'] as const) : []),
      ...(f.recovery > 0 ? (['recovery'] as const) : []),
    ],
    expiresAt: ch.expires_at.toISOString(),
  };
}

/**
 * Why a second factor failed, for the security event `auth.failed` (REQ-1.37); never shown to
 * the client. `lockedNow`: this failure locked the account.
 */
export type MfaFailure = { userId: string; reason: string; lockedNow: boolean };

/** The internal failure info of a second-factor error, if any (server-side logging only). */
export function mfaFailureOf(err: unknown): MfaFailure | null {
  if (!(err instanceof DomainError)) return null;
  const d = err.details as { mfaFailure?: MfaFailure } | undefined;
  return d?.mfaFailure ?? null;
}

const wrongCode = (method: SecondFactorMethod, failure: MfaFailure) =>
  new DomainError('UNAUTHENTICATED', 'Second factor not accepted.', {
    details: { mfaFailure: failure },
    hint:
      method === 'passkey'
        ? 'Try the passkey again or use another factor.'
        : `Check the code and try again. After ${MAX_CHALLENGE_ATTEMPTS} wrong codes you have to enter the password again; repeated failures lock the account for ${LOCKOUT_MINUTES} minutes.`,
  });

/**
 * A wrong second factor: counts towards the challenge limit and the account lockout, and is
 * audited (`user.mfa_failed`, no code). Always throws.
 */
async function secondFactorFailed(
  db: Db,
  p: Pending,
  method: SecondFactorMethod,
  requestId: string | undefined,
): Promise<never> {
  const lockedNow = await db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable('mfa_challenges')
      .set({ attempts: sql<number>`attempts + 1`, webauthn_challenge: null })
      .where('id', '=', p.ch.id)
      .returning('attempts')
      .executeTakeFirst();
    const attempts = row?.attempts ?? MAX_CHALLENGE_ATTEMPTS;
    if (attempts >= MAX_CHALLENGE_ATTEMPTS) {
      await trx.deleteFrom('mfa_challenges').where('id', '=', p.ch.id).execute();
    }
    const locked = p.ch.purpose === 'login' && (await registerFailedLogin(trx, p.user.id));
    await audit(
      trx,
      SYSTEM,
      'user.mfa_failed',
      p.user.id,
      { method, step: p.ch.purpose, attempts },
      requestId,
    );
    return locked;
  });
  throw wrongCode(method, { userId: p.user.id, reason: 'wrong_factor', lockedNow });
}

/** Ends the challenge after a valid factor; the caller starts the session. */
async function completeLogin(db: Db, p: Pending): Promise<UserRow> {
  return db.transaction().execute(async (trx) => {
    const gone = await trx
      .deleteFrom('mfa_challenges')
      .where('id', '=', p.ch.id)
      .returning('id')
      .executeTakeFirst();
    if (!gone) throw challengeInvalid();
    return trx
      .updateTable('users')
      .set({ failed_logins: 0, locked_until: null, last_login_at: new Date() })
      .where('id', '=', p.user.id)
      .returningAll()
      .executeTakeFirstOrThrow();
  });
}

/** Checks a TOTP code and consumes its time step (replay protection). */
async function acceptTotp(db: Exec, user: UserRow, code: string): Promise<boolean> {
  const row = await db
    .selectFrom('user_totp')
    .selectAll()
    .where('user_id', '=', user.id)
    .where('confirmed_at', 'is not', null)
    .executeTakeFirst();
  if (!row) return false;
  let key: Buffer;
  try {
    key = decryptTotpSecret(row.secret_encrypted, user.id);
  } catch {
    throw new DomainError('NOT_CONFIGURED', 'The TOTP secret cannot be decrypted.', {
      hint: 'MFA_SECRET_KEY or SESSION_SECRET changed. Use a passkey or a recovery code, or ask a workspace admin to reset your second factor.',
    });
  }
  const step = verifyTotp(key, code, Date.now(), Number(row.last_used_step));
  if (step === null) return false;
  const used = await db
    .updateTable('user_totp')
    .set({ last_used_step: step })
    .where('user_id', '=', user.id)
    .where('last_used_step', '<', String(step))
    .returning('user_id')
    .executeTakeFirst();
  return !!used;
}

export const totpCodeSchema = z.strictObject({ code: z.string().trim().min(6).max(12) });
export const recoveryCodeSchema = z.strictObject({ code: z.string().trim().min(16).max(40) });

export async function verifyLoginTotp(
  db: Db,
  token: string | undefined,
  input: z.input<typeof totpCodeSchema>,
  requestId?: string,
): Promise<UserRow> {
  const { code } = parseInput(totpCodeSchema, input);
  const p = await pending(db, token, 'login');
  if (await acceptTotp(db, p.user, code)) return completeLogin(db, p);
  return secondFactorFailed(db, p, 'totp', requestId);
}

export async function verifyLoginRecoveryCode(
  db: Db,
  token: string | undefined,
  input: z.input<typeof recoveryCodeSchema>,
  requestId?: string,
): Promise<UserRow> {
  const { code } = parseInput(recoveryCodeSchema, input);
  const p = await pending(db, token, 'login');
  const used = await db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable('user_recovery_codes')
      .set({ used_at: new Date() })
      .where('user_id', '=', p.user.id)
      .where('code_hash', '=', sha256(normalizeRecoveryCode(code)))
      .where('used_at', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (!row) return false;
    const left = await factorsOf(trx, p.user.id);
    await audit(
      trx,
      humanOf(p.user),
      'user.mfa_recovery_code_used',
      p.user.id,
      { remaining: left.recovery },
      requestId,
    );
    return true;
  });
  if (used) return completeLogin(db, p);
  return secondFactorFailed(db, p, 'recovery', requestId);
}

// ---------------------------------------------------------------------------------------------
// WebAuthn

const passkeyResponseSchema = z
  .looseObject({
    id: z.string().min(1).max(1400),
    rawId: z.string().min(1).max(1400),
    type: z.literal('public-key'),
    response: z.looseObject({}),
    clientExtensionResults: z.looseObject({}).optional(),
  })
  .describe('PublicKeyCredential as JSON (@simplewebauthn/browser)');

export const passkeyAssertionSchema = z.strictObject({ response: passkeyResponseSchema });
export const passkeyRegistrationSchema = z.strictObject({
  name: z.string().trim().min(1).max(PASSKEY_NAME_MAX),
  response: passkeyResponseSchema,
});

async function passkeysOf(db: Exec, userId: string): Promise<UserPasskeyRow[]> {
  return db
    .selectFrom('user_passkeys')
    .selectAll()
    .where('user_id', '=', userId)
    .orderBy('created_at')
    .execute();
}

const transportsOf = (k: UserPasskeyRow) => k.transports as AuthenticatorTransport[];

async function assertionOptions(
  db: Exec,
  userId: string,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const keys = await passkeysOf(db, userId);
  if (keys.length === 0) {
    throw new DomainError('INVALID_TRANSITION', 'No passkey is registered for this account.');
  }
  return generateAuthenticationOptions({
    rpID: cfg().rpId,
    allowCredentials: keys.map((k) => ({ id: k.credential_id, transports: transportsOf(k) })),
    userVerification: 'preferred',
  });
}

/** Verifies an assertion against the user's passkeys; updates counter and last use. */
async function acceptAssertion(
  db: Exec,
  userId: string,
  expectedChallenge: string | null,
  response: unknown,
): Promise<boolean> {
  if (!expectedChallenge) return false;
  const r = response as AuthenticationResponseJSON;
  const key = await db
    .selectFrom('user_passkeys')
    .selectAll()
    .where('user_id', '=', userId)
    .where('credential_id', '=', r.id)
    .executeTakeFirst();
  if (!key) return false;
  try {
    const out = await verifyAuthenticationResponse({
      response: r,
      expectedChallenge,
      expectedOrigin: cfg().origin,
      expectedRPID: cfg().rpId,
      credential: {
        id: key.credential_id,
        publicKey: new Uint8Array(key.public_key),
        counter: Number(key.counter),
        transports: transportsOf(key),
      },
      requireUserVerification: false,
    });
    if (!out.verified) return false;
    await db
      .updateTable('user_passkeys')
      .set({
        counter: out.authenticationInfo.newCounter,
        backed_up: out.authenticationInfo.credentialBackedUp,
        last_used_at: new Date(),
      })
      .where('id', '=', key.id)
      .execute();
    return true;
  } catch {
    return false;
  }
}

async function storeWebauthnChallenge(db: Exec, challengeId: string, challenge: string) {
  await db
    .updateTable('mfa_challenges')
    .set({ webauthn_challenge: challenge })
    .where('id', '=', challengeId)
    .execute();
}

export async function loginPasskeyOptions(
  db: Db,
  token: string | undefined,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const p = await pending(db, token, 'login');
  const opts = await assertionOptions(db, p.user.id);
  await storeWebauthnChallenge(db, p.ch.id, opts.challenge);
  return opts;
}

export async function verifyLoginPasskey(
  db: Db,
  token: string | undefined,
  input: z.input<typeof passkeyAssertionSchema>,
  requestId?: string,
): Promise<UserRow> {
  const { response } = parseInput(passkeyAssertionSchema, input);
  const p = await pending(db, token, 'login');
  if (await acceptAssertion(db, p.user.id, p.ch.webauthn_challenge, response)) {
    return completeLogin(db, p);
  }
  return secondFactorFailed(db, p, 'passkey', requestId);
}

async function registrationOptions(
  db: Exec,
  user: UserRow,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const keys = await passkeysOf(db, user.id);
  return generateRegistrationOptions({
    rpName: TOTP_ISSUER,
    rpID: cfg().rpId,
    userName: user.email ?? user.subject,
    userDisplayName: user.display_name,
    // Stable, opaque user handle (not the e-mail).
    userID: new Uint8Array(createHash('sha256').update(`spechub-user:${user.id}`).digest()),
    attestationType: 'none',
    excludeCredentials: keys.map((k) => ({ id: k.credential_id, transports: transportsOf(k) })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
  });
}

/** Verifies a registration and stores the passkey (plus recovery codes for a first factor). */
async function addPasskey(
  trx: Trx,
  user: UserRow,
  actor: HumanActor,
  expectedChallenge: string | null,
  input: z.output<typeof passkeyRegistrationSchema>,
  requestId: string | undefined,
): Promise<{ passkey: PasskeyView; recoveryCodes: string[] | null }> {
  if (!expectedChallenge) {
    throw new DomainError('INVALID_TRANSITION', 'Start the passkey registration first.', {
      hint: 'Request registration options, then create the passkey within 10 minutes.',
    });
  }
  let info;
  try {
    const out = await verifyRegistrationResponse({
      response: input.response as unknown as RegistrationResponseJSON,
      expectedChallenge,
      expectedOrigin: cfg().origin,
      expectedRPID: cfg().rpId,
      requireUserVerification: false,
    });
    if (!out.verified) throw new Error('not verified');
    info = out.registrationInfo;
  } catch {
    throw validation('The passkey could not be verified.', {
      issues: [{ path: 'response', message: 'passkey registration not verified' }],
    });
  }
  const exists = await trx
    .selectFrom('user_passkeys')
    .select('id')
    .where('credential_id', '=', info.credential.id)
    .executeTakeFirst();
  if (exists) throw new DomainError('CONFLICT', 'This passkey is already registered.');
  const recoveryCodes = await recoveryCodesForFirstFactor(trx, user.id);
  const row = await trx
    .insertInto('user_passkeys')
    .values({
      user_id: user.id,
      credential_id: info.credential.id,
      public_key: Buffer.from(info.credential.publicKey),
      counter: info.credential.counter,
      transports: (info.credential.transports ?? []).slice(0, 10),
      name: input.name,
      device_type: info.credentialDeviceType,
      backed_up: info.credentialBackedUp,
      aaguid: info.aaguid,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  await audit(
    trx,
    actor,
    'user.mfa_passkey_added',
    user.id,
    { passkeyId: row.id, name: row.name, recoveryCodesIssued: recoveryCodes !== null },
    requestId,
  );
  return { passkey: passkeyView(row), recoveryCodes };
}

function passkeyView(k: UserPasskeyRow): PasskeyView {
  return {
    id: k.id,
    name: k.name,
    createdAt: k.created_at.toISOString(),
    lastUsedAt: iso(k.last_used_at),
    deviceType: k.device_type,
    backedUp: k.backed_up,
  };
}

// ---------------------------------------------------------------------------------------------
// TOTP enrolment (own account or forced enrolment)

async function startTotp(db: Exec, user: UserRow): Promise<TotpEnrolment> {
  const existing = await db
    .selectFrom('user_totp')
    .select('confirmed_at')
    .where('user_id', '=', user.id)
    .executeTakeFirst();
  if (existing?.confirmed_at) {
    throw new DomainError('CONFLICT', 'An authenticator app is already set up.', {
      hint: 'Remove it first to set up a new one.',
    });
  }
  const key = newTotpSecret();
  const encrypted = encryptTotpSecret(key, user.id);
  await db
    .insertInto('user_totp')
    .values({ user_id: user.id, secret_encrypted: encrypted })
    .onConflict((oc) =>
      oc.column('user_id').doUpdateSet({
        secret_encrypted: encrypted,
        confirmed_at: null,
        last_used_step: 0,
        created_at: new Date(),
      }),
    )
    .execute();
  const secret = base32Encode(key);
  return {
    secret,
    uri: otpauthUri({ issuer: TOTP_ISSUER, account: user.email ?? user.subject, secret }),
  };
}

const wrongEnrolmentCode = () =>
  validation('The code is wrong. Check the time on your device and enter the current code.', {
    issues: [{ path: 'code', message: 'wrong code' }],
  });

/** Confirms a pending TOTP enrolment with a current code. */
async function confirmTotp(
  trx: Trx,
  user: UserRow,
  actor: HumanActor,
  code: string,
  requestId: string | undefined,
): Promise<{ recoveryCodes: string[] | null } | null> {
  const row = await trx
    .selectFrom('user_totp')
    .selectAll()
    .where('user_id', '=', user.id)
    .forUpdate()
    .executeTakeFirst();
  if (!row || row.confirmed_at) {
    throw new DomainError('INVALID_TRANSITION', 'Start setting up the authenticator app first.');
  }
  const step = verifyTotp(decryptTotpSecret(row.secret_encrypted, user.id), code, Date.now());
  if (step === null) return null;
  const recoveryCodes = await recoveryCodesForFirstFactor(trx, user.id);
  await trx
    .updateTable('user_totp')
    .set({ confirmed_at: new Date(), last_used_step: step })
    .where('user_id', '=', user.id)
    .execute();
  await audit(
    trx,
    actor,
    'user.mfa_totp_enabled',
    user.id,
    { recoveryCodesIssued: recoveryCodes !== null },
    requestId,
  );
  return { recoveryCodes };
}

// Forced enrolment after the password (challenge `enrol`)

export async function enrolTotpStart(db: Db, token: string | undefined): Promise<TotpEnrolment> {
  const p = await pending(db, token, 'enrol');
  return startTotp(db, p.user);
}

/** Counts a wrong enrolment code; the challenge ends after MAX_CHALLENGE_ATTEMPTS. */
async function enrolAttemptFailed(
  db: Db,
  p: Pending,
  method: SecondFactorMethod,
  requestId: string | undefined,
) {
  await db.transaction().execute(async (trx) => {
    const row = await trx
      .updateTable('mfa_challenges')
      .set({ attempts: sql<number>`attempts + 1`, webauthn_challenge: null })
      .where('id', '=', p.ch.id)
      .returning('attempts')
      .executeTakeFirst();
    if ((row?.attempts ?? MAX_CHALLENGE_ATTEMPTS) >= MAX_CHALLENGE_ATTEMPTS) {
      await trx.deleteFrom('mfa_challenges').where('id', '=', p.ch.id).execute();
    }
    await audit(
      trx,
      SYSTEM,
      'user.mfa_failed',
      p.user.id,
      { method, step: 'enrol', attempts: row?.attempts ?? MAX_CHALLENGE_ATTEMPTS },
      requestId,
    );
  });
}

export type EnrolResult = { user: UserRow; recoveryCodes: string[] | null };

export async function enrolTotpConfirm(
  db: Db,
  token: string | undefined,
  input: z.input<typeof totpCodeSchema>,
  requestId?: string,
): Promise<EnrolResult> {
  const { code } = parseInput(totpCodeSchema, input);
  const p = await pending(db, token, 'enrol');
  const out = await db.transaction().execute(async (trx) => {
    const r = await confirmTotp(trx, p.user, humanOf(p.user), code, requestId);
    if (r) await trx.deleteFrom('mfa_challenges').where('id', '=', p.ch.id).execute();
    return r;
  });
  if (!out) {
    await enrolAttemptFailed(db, p, 'totp', requestId);
    throw wrongEnrolmentCode();
  }
  const user = await completeEnrolment(db, p.user.id);
  return { user, recoveryCodes: out.recoveryCodes };
}

export async function enrolPasskeyOptions(
  db: Db,
  token: string | undefined,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const p = await pending(db, token, 'enrol');
  const opts = await registrationOptions(db, p.user);
  await storeWebauthnChallenge(db, p.ch.id, opts.challenge);
  return opts;
}

export async function enrolPasskey(
  db: Db,
  token: string | undefined,
  input: z.input<typeof passkeyRegistrationSchema>,
  requestId?: string,
): Promise<EnrolResult & { passkey: PasskeyView }> {
  const data = parseInput(passkeyRegistrationSchema, input);
  const p = await pending(db, token, 'enrol');
  // The WebAuthn challenge is single use, also when the registration fails.
  const expected = p.ch.webauthn_challenge;
  const taken = expected
    ? await db
        .updateTable('mfa_challenges')
        .set({ webauthn_challenge: null })
        .where('id', '=', p.ch.id)
        .where('webauthn_challenge', '=', expected)
        .returning('id')
        .executeTakeFirst()
    : undefined;
  let out;
  try {
    out = await db.transaction().execute(async (trx) => {
      const r = await addPasskey(
        trx,
        p.user,
        humanOf(p.user),
        taken ? expected : null,
        data,
        requestId,
      );
      await trx.deleteFrom('mfa_challenges').where('id', '=', p.ch.id).execute();
      return r;
    });
  } catch (e) {
    if (e instanceof DomainError && e.code === 'VALIDATION_FAILED') {
      await enrolAttemptFailed(db, p, 'passkey', requestId);
    }
    throw e;
  }
  const user = await completeEnrolment(db, p.user.id);
  return { user, recoveryCodes: out.recoveryCodes, passkey: out.passkey };
}

async function completeEnrolment(db: Db, userId: string): Promise<UserRow> {
  return db
    .updateTable('users')
    .set({ failed_logins: 0, locked_until: null, last_login_at: new Date() })
    .where('id', '=', userId)
    .returningAll()
    .executeTakeFirstOrThrow();
}

// ---------------------------------------------------------------------------------------------
// Re-authentication (REQ-1.33: API keys and factor changes need an authentication within 5 min)

const sessionHash = (token: string) => sha256(token);

export async function sessionAuthenticatedAt(
  db: Exec,
  sessionToken: string | undefined,
): Promise<Date | null> {
  if (!sessionToken) return null;
  const row = await db
    .selectFrom('sessions')
    .select('authenticated_at')
    .where('id_hash', '=', sessionHash(sessionToken))
    .executeTakeFirst();
  return row?.authenticated_at ?? null;
}

export const reauthUntil = (authenticatedAt: Date | null): Date | null =>
  authenticatedAt ? new Date(authenticatedAt.getTime() + REAUTH_MINUTES * 60_000) : null;

/** Throws REAUTH_REQUIRED unless the session authenticated within the last REAUTH_MINUTES. */
export async function assertRecentAuth(
  db: Exec,
  sessionToken: string | undefined,
  what: string,
): Promise<void> {
  const until = reauthUntil(await sessionAuthenticatedAt(db, sessionToken));
  if (until && until.getTime() > Date.now()) return;
  throw new DomainError('REAUTH_REQUIRED', `Confirm your identity to ${what}.`, {
    hint: `Re-authenticate (POST /auth/reauth with the password or a second factor; OIDC: sign in again) and retry within ${REAUTH_MINUTES} minutes.`,
  });
}

export const reauthSchema = z.strictObject({
  password: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe('Local accounts without a second factor'),
  code: z.string().trim().min(6).max(12).optional().describe('TOTP code (accounts with TOTP)'),
});

export type ReauthView = { authenticatedAt: string; reauthUntil: string };

async function markAuthenticated(db: Exec, sessionToken: string): Promise<ReauthView> {
  const now = new Date();
  const row = await db
    .updateTable('sessions')
    .set({ authenticated_at: now })
    .where('id_hash', '=', sessionHash(sessionToken))
    .returning('authenticated_at')
    .executeTakeFirst();
  if (!row) throw new DomainError('UNAUTHENTICATED', 'Session expired. Sign in again.');
  return { authenticatedAt: now.toISOString(), reauthUntil: reauthUntil(now)!.toISOString() };
}

const reauthFailed = (failure: MfaFailure) =>
  new DomainError('UNAUTHENTICATED', 'Re-authentication failed.', {
    details: { mfaFailure: failure },
    hint: 'Check the password or code; repeated failures lock the account temporarily.',
  });

/**
 * Re-authenticates the session: accounts with a second factor confirm with it (TOTP here, or a
 * passkey via reauthWithPasskey), local accounts without one with their password; dev-login
 * users (development only) need no credential. OIDC users sign in again at the provider.
 */
export async function reauthenticate(
  ctx: ServiceContext,
  sessionToken: string | undefined,
  input: z.input<typeof reauthSchema>,
  opts: { devLogin: boolean },
): Promise<ReauthView> {
  const me = requireHuman(ctx);
  const data = parseInput(reauthSchema, input);
  if (!sessionToken)
    throw new DomainError('FORBIDDEN', 'Only possible when signed in with the browser.');
  const user = await loadUser(ctx.db, me.userId);
  if (user.locked_until && user.locked_until.getTime() > Date.now()) {
    throw reauthFailed({ userId: user.id, reason: 'locked', lockedNow: false });
  }
  if (user.issuer === DEV_ISSUER && opts.devLogin) return markAuthenticated(ctx.db, sessionToken);
  if (user.issuer !== LOCAL_ISSUER) {
    throw new DomainError('INVALID_TRANSITION', 'Sign in again at the identity provider.', {
      hint: 'Open /auth/login?reauth=1 – a new sign-in counts as re-authentication.',
    });
  }
  const f = await factorsOf(ctx.db, user.id);
  let ok: boolean;
  if (f.totp || f.passkeys > 0) {
    if (data.code === undefined) {
      throw validation('Confirm with your second factor.', {
        issues: [{ path: 'code', message: f.totp ? 'TOTP code required' : 'use your passkey' }],
      });
    }
    ok = await acceptTotp(ctx.db, user, data.code);
  } else {
    if (data.password === undefined) {
      throw validation('Enter your password.', {
        issues: [{ path: 'password', message: 'required' }],
      });
    }
    ok = await verifyPassword(data.password, user.password_hash);
  }
  if (!ok) {
    const lockedNow = await ctx.db.transaction().execute(async (trx) => {
      const locked = await registerFailedLogin(trx, user.id);
      await audit(
        trx,
        SYSTEM,
        'user.mfa_failed',
        user.id,
        { method: data.code !== undefined ? 'totp' : 'password', step: 'reauth' },
        ctx.requestId,
      );
      return locked;
    });
    throw reauthFailed({ userId: user.id, reason: 'wrong_credential', lockedNow });
  }
  return markAuthenticated(ctx.db, sessionToken);
}

export async function reauthPasskeyOptions(
  ctx: ServiceContext,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const me = requireHuman(ctx);
  const opts = await assertionOptions(ctx.db, me.userId);
  const c = await issueChallenge(ctx.db, me.userId, 'reauth', false);
  await storeWebauthnChallenge(ctx.db, c.id, opts.challenge);
  return opts;
}

export async function reauthWithPasskey(
  ctx: ServiceContext,
  sessionToken: string | undefined,
  input: z.input<typeof passkeyAssertionSchema>,
): Promise<ReauthView> {
  const me = requireHuman(ctx);
  const { response } = parseInput(passkeyAssertionSchema, input);
  if (!sessionToken)
    throw new DomainError('FORBIDDEN', 'Only possible when signed in with the browser.');
  const ch = await takeUserChallenge(ctx.db, me.userId, 'reauth');
  if (!(await acceptAssertion(ctx.db, me.userId, ch, response))) {
    const lockedNow = await ctx.db.transaction().execute(async (trx) => {
      const locked = await registerFailedLogin(trx, me.userId);
      await audit(
        trx,
        SYSTEM,
        'user.mfa_failed',
        me.userId,
        { method: 'passkey', step: 'reauth' },
        ctx.requestId,
      );
      return locked;
    });
    throw reauthFailed({ userId: me.userId, reason: 'wrong_credential', lockedNow });
  }
  return markAuthenticated(ctx.db, sessionToken);
}

/** Removes and returns the WebAuthn challenge of a signed-in ceremony (single use). */
async function takeUserChallenge(
  db: Exec,
  userId: string,
  purpose: 'passkey_register' | 'reauth',
): Promise<string | null> {
  const row = await db
    .deleteFrom('mfa_challenges')
    .where('user_id', '=', userId)
    .where('purpose', '=', purpose)
    .returning(['webauthn_challenge', 'expires_at'])
    .executeTakeFirst();
  if (!row || row.expires_at.getTime() <= Date.now()) return null;
  return row.webauthn_challenge;
}

// ---------------------------------------------------------------------------------------------
// Own factors (account page; the route checks the session and re-authentication)

export async function getOwnMfaStatus(
  ctx: ServiceContext,
  sessionToken: string | undefined,
): Promise<MfaStatusView> {
  const me = requireHuman(ctx);
  const user = await loadUser(ctx.db, me.userId);
  const setting = await workspaceSetting(ctx.db, user.workspace_id);
  const [totp, keys, codes, authAt] = await Promise.all([
    ctx.db
      .selectFrom('user_totp')
      .select('confirmed_at')
      .where('user_id', '=', user.id)
      .executeTakeFirst(),
    passkeysOf(ctx.db, user.id),
    ctx.db
      .selectFrom('user_recovery_codes')
      .select(['used_at', 'created_at'])
      .where('user_id', '=', user.id)
      .execute(),
    sessionAuthenticatedAt(ctx.db, sessionToken),
  ]);
  return {
    required: mfaRequiredFor(setting, user),
    workspaceSetting: setting,
    available: user.issuer === LOCAL_ISSUER,
    totp: { enabled: !!totp?.confirmed_at, confirmedAt: iso(totp?.confirmed_at ?? null) },
    passkeys: keys.map(passkeyView),
    recoveryCodes: {
      remaining: codes.filter((c) => c.used_at === null).length,
      createdAt: iso(codes[0]?.created_at ?? null),
    },
    authenticatedAt: iso(authAt),
    reauthUntil: iso(reauthUntil(authAt)),
  };
}

async function selfLocal(ctx: ServiceContext): Promise<{ me: HumanActor; user: UserRow }> {
  const me = requireHuman(ctx);
  const user = await loadUser(ctx.db, me.userId);
  requireLocal(user);
  return { me, user };
}

export async function startOwnTotp(ctx: ServiceContext): Promise<TotpEnrolment> {
  const { user } = await selfLocal(ctx);
  return startTotp(ctx.db, user);
}

export async function confirmOwnTotp(
  ctx: ServiceContext,
  input: z.input<typeof totpCodeSchema>,
): Promise<{ recoveryCodes: string[] | null }> {
  const { code } = parseInput(totpCodeSchema, input);
  const { me, user } = await selfLocal(ctx);
  const out = await ctx.db
    .transaction()
    .execute((trx) => confirmTotp(trx, user, me, code, ctx.requestId));
  if (!out) throw wrongEnrolmentCode();
  return out;
}

export async function ownPasskeyOptions(
  ctx: ServiceContext,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const { user } = await selfLocal(ctx);
  const opts = await registrationOptions(ctx.db, user);
  const c = await issueChallenge(ctx.db, user.id, 'passkey_register', false);
  await storeWebauthnChallenge(ctx.db, c.id, opts.challenge);
  return opts;
}

export async function addOwnPasskey(
  ctx: ServiceContext,
  input: z.input<typeof passkeyRegistrationSchema>,
): Promise<{ passkey: PasskeyView; recoveryCodes: string[] | null }> {
  const data = parseInput(passkeyRegistrationSchema, input);
  const { me, user } = await selfLocal(ctx);
  // Taken before the transaction: single use, also when the registration fails.
  const challenge = await takeUserChallenge(ctx.db, user.id, 'passkey_register');
  return ctx.db
    .transaction()
    .execute((trx) => addPasskey(trx, user, me, challenge, data, ctx.requestId));
}

/**
 * After removing a factor: refuse if the workspace requires one and none would remain; drop the
 * recovery codes once no factor is left.
 */
async function afterFactorRemoved(trx: Trx, user: UserRow): Promise<void> {
  if (await hasSecondFactor(trx, user.id)) return;
  if (mfaRequiredFor(await workspaceSetting(trx, user.workspace_id), user)) {
    throw new DomainError('INVALID_TRANSITION', 'Your workspace requires a second factor.', {
      hint: 'Add another authenticator app or passkey before removing this one.',
    });
  }
  await trx.deleteFrom('user_recovery_codes').where('user_id', '=', user.id).execute();
}

export async function removeOwnTotp(ctx: ServiceContext): Promise<void> {
  const { me, user } = await selfLocal(ctx);
  await ctx.db.transaction().execute(async (trx) => {
    const gone = await trx
      .deleteFrom('user_totp')
      .where('user_id', '=', user.id)
      .returning('confirmed_at')
      .executeTakeFirst();
    if (!gone) throw new DomainError('NOT_FOUND', 'No authenticator app is set up.');
    await afterFactorRemoved(trx, user);
    if (gone.confirmed_at)
      await audit(trx, me, 'user.mfa_totp_removed', user.id, {}, ctx.requestId);
  });
}

export async function removeOwnPasskey(ctx: ServiceContext, passkeyId: string): Promise<void> {
  const { me, user } = await selfLocal(ctx);
  if (!/^[0-9a-f-]{36}$/i.test(passkeyId)) throw new DomainError('NOT_FOUND', 'Passkey not found.');
  await ctx.db.transaction().execute(async (trx) => {
    const gone = await trx
      .deleteFrom('user_passkeys')
      .where('id', '=', passkeyId)
      .where('user_id', '=', user.id)
      .returning(['id', 'name'])
      .executeTakeFirst();
    if (!gone) throw new DomainError('NOT_FOUND', 'Passkey not found.');
    await afterFactorRemoved(trx, user);
    await audit(
      trx,
      me,
      'user.mfa_passkey_removed',
      user.id,
      { passkeyId: gone.id, name: gone.name },
      ctx.requestId,
    );
  });
}

export async function regenerateRecoveryCodes(
  ctx: ServiceContext,
): Promise<{ recoveryCodes: string[] }> {
  const { me, user } = await selfLocal(ctx);
  return ctx.db.transaction().execute(async (trx) => {
    if (!(await hasSecondFactor(trx, user.id))) {
      throw new DomainError('INVALID_TRANSITION', 'Set up a second factor first.');
    }
    const recoveryCodes = await issueRecoveryCodes(trx, user.id);
    await audit(
      trx,
      me,
      'user.mfa_recovery_codes_generated',
      user.id,
      { count: recoveryCodes.length },
      ctx.requestId,
    );
    return { recoveryCodes };
  });
}

/**
 * Workspace admins reset the second factor of another user (lost device and no recovery
 * codes): removes TOTP, passkeys and recovery codes and ends the user's sessions. Audited
 * `user.mfa_reset`. With `mfaRequired` the user enrols again at the next sign-in.
 */
export async function resetUserMfa(ctx: ServiceContext, userId: string): Promise<void> {
  const admin = requireHuman(ctx);
  if (!admin.isWorkspaceAdmin) {
    throw new DomainError('FORBIDDEN', 'Only workspace admins can reset second factors.', {
      hint: 'Ask a workspace admin.',
    });
  }
  if (userId === admin.userId) {
    throw new DomainError('INVALID_TRANSITION', 'Change your own factors in your account.', {
      hint: 'Konto → Zweiter Faktor.',
    });
  }
  if (!/^[0-9a-f-]{36}$/i.test(userId))
    throw new DomainError('NOT_FOUND', `User ${userId} not found`);
  const self = await loadUser(ctx.db, admin.userId);
  await ctx.db.transaction().execute(async (trx) => {
    const u = await trx
      .selectFrom('users')
      .selectAll()
      .where('id', '=', userId)
      .where('workspace_id', '=', self.workspace_id)
      .forUpdate()
      .executeTakeFirst();
    if (!u) throw new DomainError('NOT_FOUND', `User ${userId} not found`);
    const f = await factorsOf(trx, u.id);
    await trx.deleteFrom('user_totp').where('user_id', '=', u.id).execute();
    await trx.deleteFrom('user_passkeys').where('user_id', '=', u.id).execute();
    await trx.deleteFrom('user_recovery_codes').where('user_id', '=', u.id).execute();
    await trx.deleteFrom('mfa_challenges').where('user_id', '=', u.id).execute();
    const ended = await trx.deleteFrom('sessions').where('user_id', '=', u.id).executeTakeFirst();
    await audit(
      trx,
      admin,
      'user.mfa_reset',
      u.id,
      {
        totp: f.totp,
        passkeys: f.passkeys,
        recoveryCodes: f.recovery,
        endedSessions: Number(ended.numDeletedRows),
      },
      ctx.requestId,
    );
  });
}

// ---------------------------------------------------------------------------------------------
// OIDC

/**
 * Checks the authentication strength an OIDC provider reports (REQ-1.33): with required `amr`
 * values the ID token's `amr` array must contain one of them, with required `acr` values its
 * `acr` must be one of them. Returns the failing claim or null.
 */
export function oidcAuthStrengthIssue(
  claims: { amr?: unknown; acr?: unknown },
  required: { amr: string[]; acr: string[] },
): 'amr' | 'acr' | null {
  if (required.amr.length > 0) {
    const amr = Array.isArray(claims.amr) ? claims.amr.filter((v) => typeof v === 'string') : [];
    if (!amr.some((v) => required.amr.includes(v))) return 'amr';
  }
  if (required.acr.length > 0) {
    if (typeof claims.acr !== 'string' || !required.acr.includes(claims.acr)) return 'acr';
  }
  return null;
}
