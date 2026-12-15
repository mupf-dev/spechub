# Contract – local accounts, user management, personal API keys (ADR-25)

Conventions from phases 1–6 apply unchanged (problem+json with `code`/`hint`, `{ items,
nextCursor }`, ISO dates, `X-Requested-With: spechub` for cookie writes, permissions only in
core). Migrations `0009_local_accounts`, `0010_user_api_keys`, `0015_sessions_security`
(REQ-1.34, REQ-1.37).

## Configuration

`AUTH_METHODS`: comma list from `oidc`, `local` (non-empty subset). Default `oidc` when
`OIDC_ISSUER` and `OIDC_CLIENT_ID` are set, otherwise `local`. `oidc` without OIDC settings or an
unknown method is a startup error. Production accepts `local` without OIDC; `DEV_LOGIN` stays
refused in production. `GET /auth/config` →
`{ methods, oidc, local, devLogin, setupRequired, mcpUrl? }`.

## Users

`users` gains `password_hash` (scrypt, `scrypt$N=131072,r=8,p=1$<salt>$<hash>`, salt per user;
hashes with other parameters, e.g. the earlier `N=32768`, keep verifying and are replaced on the
next successful sign-in),
`password_changed_at`, `disabled_at`, `failed_logins`, `locked_until`. Local accounts have
`issuer = 'local'`, `subject` = lower-case e-mail. Method shown in the UI: `local`, `oidc`,
`dev` (issuer `dev-login`). `/auth/me` adds `method` and `hasPassword`.

- Password policy (REQ-1.34): 12–256 characters; not on the bundled deny list (20,000 common
  passwords of 12+ characters from SecLists, `packages/core/data/`, compared lower-case and after
  undoing leetspeak `0→o 1→i 3→e 4→a 5→s 7→t 8→b 9→g @→a $→s !→i`); not one repeated character;
  not the e-mail or its local part; no context word of 4+ letters (product name `SpecHub`,
  workspace names, `PASSWORD_CONTEXT_WORDS`; multi-word names also word by word; compared on the
  letters of the password after undoing leetspeak). With `PASSWORD_BREACH_CHECK=on` additionally
  not breached: `GET https://api.pwnedpasswords.com/range/<first 5 hex of SHA-1>` with
  `Add-Padding: true`, 3 s timeout, fail open (log `password.breach_check_failed`). All failures
  `VALIDATION_FAILED`, path `password`.
- Disabled users cannot sign in by any method; disabling ends all sessions, unused one-time
  links and (with API keys) revokes their keys.

## One-time links (`account_tokens`)

Random 32 bytes (base64url); only SHA-256 is stored. Kinds: `setup` (no user, 24 h), `invite`
(72 h), `reset` (24 h). A new link replaces older unused links of the same user (or the older
setup link). Links are single use; invalid, expired, used or for a disabled user →
`NOT_FOUND` "This link is invalid, expired or has already been used". Pages:
`${PUBLIC_URL}/setup?token=…`, `${PUBLIC_URL}/password?token=…` (query strings and the
`Referer` header are not logged).

## Sign-in endpoints (`/auth`, rate limited per IP, CSRF header required)

| Endpoint                  | Body                                      | Result                             |
| ------------------------- | ----------------------------------------- | ---------------------------------- |
| `POST /auth/local/login`  | `{ email, password }`                     | 200 me + session cookie            |
| `POST /auth/setup`        | `{ token, email, displayName, password }` | 200 me (workspace admin) + session |
| `POST /auth/link-info`    | `{ token }`                               | `{ kind, email, displayName }`     |
| `POST /auth/password/set` | `{ token, password }` (invite/reset link) | 200 me + session                   |

All return 404 when `local` is not enabled. Login failures (unknown e-mail, wrong password,
locked, disabled, invitation not accepted) all return the same `UNAUTHENTICATED` problem;
unknown users are checked against a dummy hash. After 10 failures in a row the account is locked
for 15 minutes (audit `user.locked`, actor system). The setup link is refused (`CONFLICT`) once an
enabled local workspace admin exists. Setup and links convert a dev-login user with the same
e-mail into a local account (same user id, memberships kept); OIDC users are never converted.

First admin: at every start with `local` enabled and no enabled workspace admin with a local
password, the server replaces the setup link and logs it once (`setupUrl`, level warn). CLI:
`node packages/server/src/cli.ts create-admin --email <e-mail> --name <name>` creates the local
admin (or makes the local/dev-login user with that e-mail admin) and prints a password link
(72 h).

## REST (`/api/v1`, tag `users`)

| Endpoint                                                         | Who                           | Result                   |
| ---------------------------------------------------------------- | ----------------------------- | ------------------------ |
| `GET /api/v1/admin/users`                                        | workspace admin               | page of `AdminUserView`  |
| `POST /api/v1/admin/users` `{email, displayName}`                | workspace admin               | 201 `{ user, link }`     |
| `PATCH /api/v1/admin/users/:id` `{disabled?, isWorkspaceAdmin?}` | workspace admin               | `AdminUserView`          |
| `POST /api/v1/admin/users/:id/password-link`                     | workspace admin               | 201 `{ url, expiresAt }` |
| `POST /api/v1/me/password` `{currentPassword, newPassword}`      | session only                  | `{ endedSessions }`      |
| `POST /api/v1/me/sessions/end-others`                            | session only                  | `{ endedSessions }`      |
| `GET /api/v1/me/sessions`                                        | human                         | page of `SessionView`    |
| `POST /api/v1/me/sessions/:sessionId/end`                        | session only                  | `{ endedSessions }`      |
| `POST /api/v1/admin/users/:id/sessions/end`                      | workspace admin, session only | `{ endedSessions }`      |
| `POST /api/v1/admin/sessions/end-all`                            | workspace admin, session only | `{ endedSessions }`      |
| `PATCH /api/v1/me` `{displayName}` (REQ-1.38)                    | human                         | `MeView`                 |
| `PATCH /api/v1/admin/users/:id` `{email}`                        | admin, session                | `AdminUserView`          |
| `POST /api/v1/admin/users/:id/erase` `{confirm}` (REQ-1.38)      | admin, session                | `AdminUserView`          |

`AdminUserView = { id, displayName, email, method, isWorkspaceAdmin, disabled, pending, erased,
lockedUntil, lastLoginAt, createdAt }`; `link = { url, expiresAt }` (shown once,
`Cache-Control: no-store`). Inviting an e-mail with a local or OIDC account → `CONFLICT`; a
dev-login user is invited for conversion. Password links for OIDC users → `INVALID_TRANSITION`.
The last enabled workspace admin can neither lose admin rights nor be disabled, and admins
cannot disable themselves (`INVALID_TRANSITION`). A wrong current password is
`VALIDATION_FAILED` (path `currentPassword`); changing it ends the other sessions.

Personal data (REQ-1.38, ADR-26): `PATCH /api/v1/me` sets the own display name (1–200
characters; kept across OIDC sign-ins). `email` in `PATCH /api/v1/admin/users/:id` corrects the
address of a local account (also its sign-in name); OIDC and dev-login users →
`INVALID_TRANSITION`, an address used by another user → `CONFLICT`; needs a recent
re-authentication of the admin (`REAUTH_REQUIRED` otherwise, REQ-1.33); bearer keys → `FORBIDDEN`.
`POST …/erase` erases a disabled user (`INVALID_TRANSITION` if enabled or oneself, `CONFLICT`
if already erased); `confirm` must equal the display name exactly (`VALIDATION_FAILED`); needs a
recent re-authentication (`REAUTH_REQUIRED`); bearer keys → `FORBIDDEN`. TOTP, passkeys,
recovery codes and pending MFA challenges of the user are deleted. Afterwards `displayName` is
the neutral marker `Erased person (#<id prefix>)` (translated by the UI), `email` null, `erased`
true; in audit documents erased values read `{ "erased": true, "label": "Erased person (#…)" }`
and an erased actor has `actor.erased: "erased"`; enabling, granting admin or changing the e-mail → `INVALID_TRANSITION`; the
OIDC identity cannot sign in again (`FORBIDDEN`).

Sessions (REQ-1.37): `SessionView = { id, createdAt, lastSeenAt, expiresAt, userAgent, current }`
– `id` is a public UUID (migration 0015), never the cookie token or its hash; `userAgent` is the
`User-Agent` at sign-in (control characters dropped, max 512 characters); `current` marks the
session of the request (always false with an API key). Only unexpired sessions are listed, current
first in the UI. Ending another user's session id, an unknown or ended one → `NOT_FOUND`. Admins
ending their own sessions or all sessions keep the session of the request. Parallel sessions are
allowed.

## Security events (REQ-1.37)

JSON log lines at level warn with `event`, `clientIp` and the request id; never passwords, tokens,
cookies or hashes. `auth.failed` (`method`: `local` | `oidc` | `dev` | `api_key` |
`agent_token`, `accountId` or null, `reason`: `unknown_user` | `wrong_password` | `locked` |
`disabled` | `invalid_token` | `provider_error` | `state`), `account.locked` (`accountId`),
`authz.denied` (`actor { kind, id, tokenId? }`, `permission` or null, `object` = `<METHOD>
<path>` or `tool:<name>` on MCP, `code`: `FORBIDDEN` | `SCOPE_INSUFFICIENT` |
`HUMAN_APPROVAL_REQUIRED`), `csrf.missing` (`method`, `path`, `actor`), `rate_limit.exceeded`
(`limit`, `path`). The refused permission travels on `DomainError.permission` and is not part of
the problem document.

## Personal API keys (`user_api_keys`)

`shu_<prefix>_<secret>` (prefix 8 base32 characters, secret 32 random bytes base64url); stored
like agent tokens: prefix + SHA-256 of the secret, constant-time comparison, `last_used_at` at
most once per minute. Expiry mandatory, at most 365 days (`createTokenSchema`: `name` +
`expiresInDays` or `expiresAt`). Sent as `Authorization: Bearer shu_…` on `/api` and `/auth`, a key
acts as its human with the human's roles (no CSRF header needed). Revoked or expired keys and
keys of disabled users → 401 (hint names Konto → API-Schlüssel). Disabling a user revokes all
their keys; re-enabling does not restore them. Audit entries written with a key carry its id in
`actor_token_id` (`AuditEntryView.actor.tokenId`).

| Endpoint                                              | Who                                  | Result                     |
| ----------------------------------------------------- | ------------------------------------ | -------------------------- |
| `GET /api/v1/me/api-keys`                             | human                                | page of `ApiKeyView`       |
| `POST /api/v1/me/api-keys`                            | human, session only, re-auth ≤ 5 min | 201 `ApiKeyView & { key }` |
| `POST /api/v1/me/api-keys/:keyId/revoke`              | owner                                | `ApiKeyView`               |
| `GET /api/v1/admin/users/:id/api-keys`                | workspace admin                      | page of `ApiKeyView`       |
| `POST /api/v1/admin/users/:id/api-keys/:keyId/revoke` | workspace admin                      | `ApiKeyView`               |

`ApiKeyView = { id, userId, name, prefix, createdAt, expiresAt, lastUsedAt, revokedAt, status }`
(`active` | `expired` | `revoked`). A key cannot create keys, change the password or end
sessions (`FORBIDDEN`). Audit: `user.api_key_created`, `user.api_key_revoked` (`object_type`
`api_key`, `object_id` `<userId>/<keyId>`; name, prefix, expiry, revoked flag – never the key).

## Second factor (REQ-1.33, ADR-34, migration `0014_mfa`)

Local accounts only; OIDC users rely on the identity provider (`OIDC_REQUIRED_AMR` /
`OIDC_REQUIRED_ACR`: the callback refuses ID tokens whose `amr` contains none of the listed values
or whose `acr` is not listed; `acr_values` is sent when ACR values are configured).

- **TOTP** (RFC 6238, node:crypto): SHA-1, 30 s, 6 digits, ±1 step; each step is accepted once
  per user (`user_totp.last_used_step`). Secret: 20 random bytes, AES-256-GCM with the user id as
  AAD, key = HKDF-SHA-256(`MFA_SECRET_KEY` or `SESSION_SECRET`). Enrolment: start → `{ secret, uri
}` (otpauth URI, QR rendered client-side), confirm with a current code.
- **Passkeys** (WebAuthn, `@simplewebauthn/server`): rp id = host of `PUBLIC_URL`, origin =
  `PUBLIC_URL`, attestation `none`, user verification preferred, several named passkeys per user,
  signature counter stored. Used as second factor only (no passwordless sign-in).
- **Recovery codes**: 10 codes `xxxx-xxxx-xxxx-xxxx` (80 bits) issued with the first factor or on
  request, shown once, stored as SHA-256, single use. Removing the last factor deletes them.
- **Workspace setting** `mfaRequired` (`off` | `admins` | `all`) in `GET/PATCH
/api/v1/workspace/settings` (workspace admin, `If-Match`, audit `workspace.settings_updated`).
  `admins` means local accounts with workspace admin rights. The last factor cannot be removed
  while the setting applies to the user (`INVALID_TRANSITION`).
- **Sign-in**: `POST /auth/local/login`, `/auth/setup` and `/auth/password/set` answer **202**
  `{ next: 'verify' | 'enrol', methods, expiresAt }` instead of 200 when the user has a factor
  (`verify`) or the setting requires one the user lacks (`enrol`); no session cookie, only the
  httpOnly cookie `spechub_mfa` (path `/auth`, random token stored as SHA-256, 10 minutes). So a
  reset or invitation link never bypasses the factor. While a factor is pending the password does
  not reset the failure counter; a wrong factor increments it (lockout after 10), 5 wrong factors
  end the challenge.

| Endpoint (`/auth`, rate limited per IP) | Body                   | Result                             |
| --------------------------------------- | ---------------------- | ---------------------------------- |
| `GET /auth/mfa`                         | –                      | pending step (404 if none)         |
| `POST /auth/mfa/totp`                   | `{ code }`             | 200 me + session                   |
| `POST /auth/mfa/recovery`               | `{ code }`             | 200 me + session                   |
| `POST /auth/mfa/passkey/options`        | –                      | WebAuthn request options           |
| `POST /auth/mfa/passkey`                | `{ response }`         | 200 me + session                   |
| `POST /auth/mfa/enrol/totp`             | –                      | `{ secret, uri }`                  |
| `POST /auth/mfa/enrol/totp/confirm`     | `{ code }`             | `{ user, recoveryCodes }` + sess.  |
| `POST /auth/mfa/enrol/passkey/options`  | –                      | WebAuthn creation options          |
| `POST /auth/mfa/enrol/passkey`          | `{ name, response }`   | `{ user, recoveryCodes }` + sess.  |
| `POST /auth/reauth`                     | `{ password?, code? }` | `{ authenticatedAt, reauthUntil }` |
| `POST /auth/reauth/passkey/options`     | –                      | WebAuthn request options           |
| `POST /auth/reauth/passkey`             | `{ response }`         | `{ authenticatedAt, reauthUntil }` |

- **Re-authentication**: `sessions.authenticated_at` is set at sign-in and by `/auth/reauth*`.
  Creating a personal API key, every change below and the admin reset need it within the last 5
  minutes, else `403 REAUTH_REQUIRED` (hint names `/auth/reauth`). Accounts with a factor
  re-authenticate with it (TOTP code or passkey; the password alone is refused), accounts without
  one with the password, dev-login users without a credential (development only), OIDC users via
  `GET /auth/login?reauth=1&returnTo=/account` (`prompt=login`; the new session replaces the old).
  Only browser sessions (not API keys) can re-authenticate or change factors.

| Endpoint (`/api/v1`, tag `users`)                | Who                      | Result                                   |
| ------------------------------------------------ | ------------------------ | ---------------------------------------- |
| `GET /api/v1/me/mfa`                             | human                    | `MfaStatusView`                          |
| `POST /api/v1/me/mfa/totp`                       | session, re-auth         | `{ secret, uri }`                        |
| `POST /api/v1/me/mfa/totp/confirm` `{code}`      | session, re-auth         | `{ recoveryCodes: string[] \| null }`    |
| `DELETE /api/v1/me/mfa/totp`                     | session, re-auth         | 204                                      |
| `POST /api/v1/me/mfa/passkeys/options`           | session, re-auth         | WebAuthn creation options                |
| `POST /api/v1/me/mfa/passkeys` `{name,response}` | session, re-auth         | 201 `{ passkey, recoveryCodes }`         |
| `DELETE /api/v1/me/mfa/passkeys/:passkeyId`      | session, re-auth         | 204                                      |
| `POST /api/v1/me/mfa/recovery-codes`             | session, re-auth         | `{ recoveryCodes }` (replaces old codes) |
| `POST /api/v1/admin/users/:id/mfa/reset`         | workspace admin, re-auth | 204 (factors removed, sessions ended)    |

`MfaStatusView = { required, workspaceSetting, available, totp: { enabled, confirmedAt },
passkeys: PasskeyView[], recoveryCodes: { remaining, createdAt }, authenticatedAt, reauthUntil }`,
`PasskeyView = { id, name, createdAt, lastUsedAt, deviceType, backedUp }`. `AdminUserView` gains
`mfa` (has TOTP or a passkey). Responses with secrets or codes carry `Cache-Control: no-store`.

Audit (`object_type` `user`): `user.mfa_totp_enabled`, `user.mfa_totp_removed`,
`user.mfa_passkey_added`, `user.mfa_passkey_removed` (`{ passkeyId, name }`),
`user.mfa_recovery_codes_generated` (`{ count }`), `user.mfa_recovery_code_used`
(`{ remaining }`), `user.mfa_failed` (actor system, `{ method, step, attempts? }`),
`user.mfa_reset` (`{ totp, passkeys, recoveryCodes, endedSessions }`) – never secrets, codes or
challenges. Security events: `auth.failed` with method `totp`, `webauthn`, `recovery` (or `local`
for a password re-authentication) and `account.locked`.

## Audit

Workspace-level entries (`project_id` null, `object_type` `user`, `object_id` user id):
`user.setup_completed`, `user.admin_created` (CLI, actor system), `user.invited`,
`user.invitation_accepted`, `user.password_link_created`, `user.password_reset`,
`user.password_changed`, `user.sessions_ended`, `user.disabled`, `user.enabled`,
`user.admin_granted`, `user.admin_revoked`, `user.locked`; `user.sessions_ended` is also written
when a user ends one session (`{ endedSessions: 1, sessionId }`) and when a workspace admin ends
the sessions of a user (`{ endedSessions, by: 'workspace_admin' }`); ending the sessions of all
users writes `workspace.sessions_ended` (`object_type` `workspace`, `{ endedSessions }`). Documents hold e-mail, name, method,
admin and disabled flags and link ids/kinds/expiry – never passwords, hashes or tokens.
REQ-1.38 adds `user.display_name_changed`, `user.email_changed` (old and new value) and
`user.erased` (counts only). Names and e-mail addresses in all entries are encrypted per person
(ADR-26) and shown decrypted while the person key exists.
