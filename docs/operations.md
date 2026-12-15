# SpecHub operations guide

Status: phase 6 (SPEC-1 complete: REST, UI, MCP, webhooks, hardening). Configuration is by
environment variables only (REQ-1.25); nothing secret lives in the repository.

## Quick start (local)

```sh
cp .env.example .env   # then set POSTGRES_PASSWORD and SPECHUB_DB_PASSWORD (openssl rand -hex 24)
docker compose up --build
```

There are no default database passwords (REQ-1.35): without `POSTGRES_PASSWORD` or
`SPECHUB_DB_PASSWORD` compose stops with an explanatory message before starting anything.

This starts three containers from one image (ADR-2):

| Service | Port (host) | Command                            | Purpose                                        |
| ------- | ----------- | ---------------------------------- | ---------------------------------------------- |
| `db`    | –           | `postgres:18`                      | PostgreSQL, data in volume `spechub_db-data`   |
| `app`   | 3000        | `node packages/server/src/main.ts` | REST API `/api/v1`, web UI, auth, migrations   |
| `mcp`   | 3001        | `node packages/mcp/src/main.ts`    | MCP server (Streamable HTTP at `/mcp`, ADR-11) |

Host ports are bound to `127.0.0.1` only (`APP_HOST_BIND`, `MCP_HOST_BIND` to change); other
clients reach SpecHub through a TLS reverse proxy.

Start order: `db` healthy -> `app` (applies pending migrations, then listens) healthy -> `mcp`.

Apart from the two passwords the defaults are a development setup: `NODE_ENV=development`,
`DEV_LOGIN=true`, `SEED_SAMPLE_DATA=true`, owner role `spechub`, runtime role `spechub_app` (see
"Database roles"). An existing `spechub_db-data` volume from before keeps its password: set
`POSTGRES_PASSWORD=spechub` for it, or start with a fresh volume. Open
<http://localhost:3000> and use the dev login, or create a local admin with the setup link from
`docker compose logs app | grep setupUrl`. **Never expose this setup to a network.**

### Sample data

With `SEED_SAMPLE_DATA=true` the app imports, on a database without any project, the project
`SPECHUB` with all specs from `docs/specs` (SPEC-1, SPEC-2) and then all decisions from
`docs/decisions` (ADR-1 … ADR-26, in number order, so their requirement links resolve). The
importing user is the system user "SpecHub Sample". On top of that a traceability demo on SPEC-1,
written through the regular services (so the audit log shows it): revision 1 (the docs file)
approved by the second system user "Sample Maintainer", PLAN-1 with eight tasks (mixed statuses,
dependencies, three with evidence on `example.com`, four requirements uncovered), revision 2
approved with a changed REQ-1.12 (TASK-5 stale), revision 3 in review with a review request,
anchored comments (one resolved, one open), two questions (one answered with ADR-27 as
follow-up, one open and blocking), ADR-28 proposed, ADR-29 rejected and the agent identity
"Sample Agent" (scope `propose`, no token). The project stays in team mode. Exporting revision 1
of a spec and the imported decisions reproduces the docs files; for SPEC-1 only the status and
approval lines of the front matter differ. With `DEV_LOGIN=true` every dev-login user
becomes maintainer of `SPECHUB` so the data is visible; workspace admins see it anyway. The import runs once: as soon as any
project exists it is skipped, so it never touches production data.

To customise, copy `.env.example` to `.env`. Compose reads `.env` for variable substitution; the
file is git-ignored and is never copied into the image (`.dockerignore`).

## Image

- `Dockerfile`, multi-stage on `node:24-bookworm-slim`. Node 24 runs the TypeScript sources
  directly (type stripping); only the web UI is built (Vite -> `packages/web/dist`).
- Runs as uid/gid `1000` (`node`); application files are owned by root and read-only for it.
- Default command `packages/server/src/main.ts`; MCP:
  `docker run … spechub packages/mcp/src/main.ts` (the entrypoint is `node`).
- Contains `docs/specs` and `docs/decisions` for the sample data import.
- `HEALTHCHECK` calls `GET /health` on `$PORT`, or on `$HEALTHCHECK_URL` if set (the compose
  `mcp` service sets it to `http://127.0.0.1:$MCP_PORT/health`, so the MCP entry point must serve
  `/health` too).
- **Lockfile:** dependencies are installed with `npm ci` from `package-lock.json`. If the lockfile
  is missing the build fails, unless built with `--build-arg REQUIRE_LOCKFILE=false`, which falls
  back to `npm install` (not reproducible; for local experiments only). CI always requires the
  lockfile and never sets that argument; release images must not be built without it.

Build: `docker build -t spechub:<version> .`

## Configuration

Configuration comes only from environment variables (REQ-1.25), validated at startup by
`packages/core/src/config.ts`. Invalid values stop the process with a message naming the
variables (never their values).

| Variable                      | Default                             | Description                                                                                                                                                                                                                                                                                                                      |
| ----------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                    | `development` (image: `production`) | `development`, `test` or `production`. `production` refuses `DEV_LOGIN`.                                                                                                                                                                                                                                                         |
| `DATABASE_URL`                | – (required)                        | PostgreSQL URL of the runtime role (app and MCP), e.g. `postgres://spechub_app:pass@host:5432/spechub?sslmode=verify-full`. Compose derives it from `SPECHUB_DB_USER`/`SPECHUB_DB_PASSWORD`. See "Database roles" and "TLS to the database".                                                                                     |
| `MIGRATION_DATABASE_URL`      | – (DATABASE_URL migrates)           | Owner role for migrations (REQ-1.35, app only). When set, the app migrates with it, creates the runtime role of `DATABASE_URL` if missing (needs CREATEROLE) and grants it DML only. Unset: `DATABASE_URL` migrates and owns the schema (warning at startup). Compose: `POSTGRES_USER`/`PASSWORD`.                               |
| `TRUST_PROXY`                 | – (off)                             | Reverse proxies whose `X-Forwarded-For`/`-Proto` are trusted (REQ-1.35): a hop count (`1`), or a comma list of IPs/CIDRs (`10.0.0.5,172.18.0.0/16`; also `loopback`, `uniquelocal`). Off: client IP = socket address. `true` trusts every peer: only if the proxy is the only way in.                                            |
| `PORT`                        | `3000`                              | Listen port of the app (REST + UI).                                                                                                                                                                                                                                                                                              |
| `MCP_PORT`                    | `3001`                              | Listen port of the MCP server.                                                                                                                                                                                                                                                                                                   |
| `PUBLIC_URL`                  | `http://localhost:3000`             | Public base URL of the app as browsers see it (scheme, host, optional path). Used for the OIDC redirect URI and links.                                                                                                                                                                                                           |
| `LOG_LEVEL`                   | `info`                              | `fatal`, `error`, `warn`, `info`, `debug`, `trace`. Logs are JSON on stdout; spec contents and tokens are never logged.                                                                                                                                                                                                          |
| `DEV_LOGIN`                   | `false` (compose: `true`)           | Enables `POST /auth/dev-login` (log in as any e-mail without an IdP). Refused with `NODE_ENV=production`.                                                                                                                                                                                                                        |
| `AUTH_METHODS`                | `oidc` if configured, else `local`  | Sign-in methods (ADR-25): comma list from `oidc`, `local`. `oidc` needs `OIDC_ISSUER` and `OIDC_CLIENT_ID`. See "Login".                                                                                                                                                                                                         |
| `SESSION_TTL_HOURS`           | `12`                                | Absolute session lifetime.                                                                                                                                                                                                                                                                                                       |
| `PASSWORD_CONTEXT_WORDS`      | –                                   | Comma-separated extra words new passwords must not contain (REQ-1.34), e.g. organisation names. The product name and the workspace names always count.                                                                                                                                                                           |
| `PASSWORD_BREACH_CHECK`       | `off`                               | `on`: new passwords are also checked against breached passwords at Have I Been Pwned via k-anonymity (only the first 5 characters of the SHA-1 leave the server; 3 s timeout; if the service is unreachable the password is accepted and `password.breach_check_failed` is logged). Keep `off` for offline installations.        |
| `SESSION_IDLE_MINUTES`        | `120`                               | Session idle timeout.                                                                                                                                                                                                                                                                                                            |
| `OIDC_ISSUER`                 | –                                   | OIDC issuer URL (discovery via `/.well-known/openid-configuration`). Used when `AUTH_METHODS` contains `oidc` (default when `OIDC_ISSUER` and `OIDC_CLIENT_ID` are set).                                                                                                                                                         |
| `OIDC_CLIENT_ID`              | –                                   | Client (application) ID.                                                                                                                                                                                                                                                                                                         |
| `OIDC_CLIENT_SECRET`          | –                                   | Client secret (confidential client). Secret: pass via the environment or a secret store, never commit it.                                                                                                                                                                                                                        |
| `SESSION_SECRET`              | dev: random per process             | Signs the OIDC state cookie. Required in production, at least 32 characters (`openssl rand -hex 32`). Secret.                                                                                                                                                                                                                    |
| `OIDC_SCOPES`                 | `openid profile email`              | Requested scopes.                                                                                                                                                                                                                                                                                                                |
| `OIDC_REQUIRED_AMR`           | –                                   | Comma list (REQ-1.33): the ID token's `amr` must contain at least one of these values, e.g. `mfa` (Entra ID: `mfa`; others: `hwk`, `otp`, …). Otherwise the sign-in is refused and `auth.oidc_strength_rejected` is logged.                                                                                                      |
| `OIDC_REQUIRED_ACR`           | –                                   | Comma list (REQ-1.33): the ID token's `acr` must be one of these values; also sent as `acr_values` in the authorization request.                                                                                                                                                                                                 |
| `MFA_SECRET_KEY`              | derived from `SESSION_SECRET`       | Encrypts TOTP secrets at rest (AES-256-GCM, key via HKDF, REQ-1.33). At least 32 characters. Recommended in production: without it, rotating `SESSION_SECRET` makes all authenticator apps unusable (users then sign in with a passkey or recovery code, or an admin resets their second factor). Secret.                        |
| `BOOTSTRAP_ADMIN_EMAIL`       | –                                   | OIDC and dev login: the first user signing in with this e-mail becomes workspace admin (ADR-6). Local accounts use the setup link instead.                                                                                                                                                                                       |
| `SEED_SAMPLE_DATA`            | `false` (compose: `true`)           | Import `docs/specs` and `docs/decisions` as sample data on first start (see "Sample data").                                                                                                                                                                                                                                      |
| `MCP_PUBLIC_URL`              | –                                   | Public URL of the MCP endpoint as agents reach it, e.g. `https://mcp.spechub.example.com/mcp`. Shown in the UI ("connect agents"); its origin is also allowed as browser `Origin` on `/mcp`.                                                                                                                                     |
| `MCP_ALLOWED_HOSTS`           | – (any)                             | Comma-separated host names (without port) the MCP server accepts in the `Host` header (DNS rebinding protection), e.g. `mcp.spechub.example.com`. Other hosts get 403 `HOST_NOT_ALLOWED`. Set it in production.                                                                                                                  |
| `WEBHOOK_SECRET_KEY`          | –                                   | Key that encrypts webhook signing secrets at rest (AES-256-GCM, key = SHA-256 of the value); at least 32 characters (`openssl rand -base64 48`). Required to create webhooks; the app refuses to start when active webhooks exist and the key is missing. Secret; keep it stable (see "Webhooks").                               |
| `PERSONAL_DATA_KEY`           | dev: derived from `SESSION_SECRET`  | Master key for personal data (REQ-1.38, ADR-26): wraps the per-person keys that encrypt names and e-mail addresses in the audit log. At least 32 characters (`openssl rand -base64 48`). **Required in production**; the app refuses to start without it. Secret; back it up separately from the database (see "Personal data"). |
| `PERSONAL_DATA_KEY_PREVIOUS`  | –                                   | Former `PERSONAL_DATA_KEY` values (comma-separated), accepted while person keys are re-wrapped after a rotation (see "Personal data"). Secret.                                                                                                                                                                                   |
| `PRIVACY_URL`                 | –                                   | URL of the operator's privacy notice (DSGVO Art. 13), linked on the login page and in the footer.                                                                                                                                                                                                                                |
| `IMPRINT_URL`                 | –                                   | URL of the operator's imprint, linked on the login page and in the footer.                                                                                                                                                                                                                                                       |
| `RETENTION_SESSIONS_DAYS`     | `7`                                 | Ended sessions (expired or idle) are deleted this many days later (REQ-1.38).                                                                                                                                                                                                                                                    |
| `RETENTION_OUTBOX_DAYS`       | `30`                                | Finished webhook/adapter deliveries and dispatched outbox events without pending deliveries are deleted after this many days (at least 1).                                                                                                                                                                                       |
| `RETENTION_LINKS_DAYS`        | `30`                                | Used or expired one-time links (setup, invitation, password reset) are deleted after this many days.                                                                                                                                                                                                                             |
| `RETENTION_INTERVAL_MS`       | `86400000`                          | Interval of the retention job in the app process (daily); one instance at a time (advisory lock). `0` disables it in this instance.                                                                                                                                                                                              |
| `WEBHOOK_ALLOW_PRIVATE`       | `false`                             | Allow webhook targets on private, loopback, link-local and reserved addresses. Development and tests only.                                                                                                                                                                                                                       |
| `OUTBOX_INTERVAL_MS`          | `2000`                              | Interval of the outbox worker (webhooks, adapters) in the app process; `0` disables delivery in this instance.                                                                                                                                                                                                                   |
| `CATALOG_UPDATE_INTERVAL_MS`  | `3600000`                           | How often the app process looks for due catalog update sources (each source is checked daily or weekly; changes become draft revisions, never approved automatically). `0` disables the job in this instance. Fetches use the webhook SSRF guard (`WEBHOOK_ALLOW_PRIVATE`).                                                      |
| `DEVIATION_CHECK_INTERVAL_MS` | `3600000`                           | Interval of the deviation check (ADR-23: reminders and overdue deviations) in the app process; the check is idempotent per day and runs in one instance at a time (advisory lock). `0` disables it in this instance.                                                                                                             |
| `RATE_LIMIT_AUTH_MAX`         | `30`                                | Requests per window and client IP on `/auth/*` (login, callback, dev login, logout; not `/auth/me`, `/auth/config`). `0` disables.                                                                                                                                                                                               |
| `RATE_LIMIT_READ_MAX`         | `1200`                              | Reads (GET/HEAD) per window and actor on `/api/*` (REQ-1.36). Actor = session, agent token or personal API key; anonymous requests count per client IP. `0` disables.                                                                                                                                                            |
| `RATE_LIMIT_WRITE_MAX`        | `300`                               | Writes (POST/PUT/PATCH/DELETE) per window and actor on `/api/*` (sessions too). `0` disables.                                                                                                                                                                                                                                    |
| `RATE_LIMIT_EXPENSIVE_MAX`    | `60`                                | Expensive operations per window and actor, own budget: exports (spec, decision, catalog, audit, SoA), search, context bundles, bulk proposal/chat decisions, OSCAL import and preview, update-source checks, audit verification; MCP tools `search` and `get_context_bundle`. `0` disables.                                      |
| `RATE_LIMIT_MCP_MAX`          | `600`                               | MCP HTTP requests per window and agent token. `0` disables.                                                                                                                                                                                                                                                                      |
| `RATE_LIMIT_WINDOW_SECONDS`   | `60`                                | Window of all rate limits. Counters live in process memory per instance (with n replicas the effective limit is n × max).                                                                                                                                                                                                        |
| `OUTBOUND_ALLOWED_HOSTS`      | – (any public host)                 | Allowlist for outgoing requests (REQ-1.36): webhooks and catalog update sources only reach these host names; `*.example.com` allows subdomains. Checked when a URL is saved and before every request; applies on top of the private-address block.                                                                               |
| `WEB_DIST`                    | image: `/app/packages/web/dist`     | Directory of the built web UI served by the app.                                                                                                                                                                                                                                                                                 |
| `HEALTHCHECK_URL`             | –                                   | Image only: URL probed by the container `HEALTHCHECK` instead of `http://127.0.0.1:$PORT/health`.                                                                                                                                                                                                                                |

Compose-only variables (see `.env.example`): `POSTGRES_USER`, `POSTGRES_PASSWORD` (required),
`POSTGRES_DB`, `SPECHUB_DB_USER` (default `spechub_app`), `SPECHUB_DB_PASSWORD` (required),
`APP_HOST_PORT`, `MCP_HOST_PORT`, `APP_HOST_BIND`, `MCP_HOST_BIND` (default `127.0.0.1`),
`SPECHUB_IMAGE`, `REQUIRE_LOCKFILE`.

Test-only: `TEST_DATABASE_URL` – PostgreSQL URL with permission to create databases; the test
suite creates and migrates its own databases (ADR-13).

### Production checklist

- `NODE_ENV=production`, `DEV_LOGIN` unset or `false`.
- `AUTH_METHODS` chosen: `oidc` (configure `OIDC_ISSUER`, `OIDC_CLIENT_ID`,
  `OIDC_CLIENT_SECRET`), `local`, or both; `PUBLIC_URL` set to the external HTTPS URL.
- TLS terminated by a reverse proxy in front of `app` and `mcp`; session cookies are `Secure`
  and, with an https `PUBLIC_URL`, named `__Host-spechub_session`.
- `TRUST_PROXY` set to the proxy's address (or hop count); otherwise every client has the
  proxy's IP for rate limits and logs.
- Strong, unique `POSTGRES_PASSWORD` and `SPECHUB_DB_PASSWORD`; Postgres not published to the
  network; separate owner and runtime roles (`MIGRATION_DATABASE_URL`, "Database roles");
  `sslmode=verify-full` when the database is reached over a network.
- `OUTBOUND_ALLOWED_HOSTS` set if webhooks and update sources only need a few hosts.
- First admin: `local` – the one-time setup link from the log or `cli.ts create-admin` (below);
  `oidc` – `BOOTSTRAP_ADMIN_EMAIL`, removable afterwards.
- No reverse-proxy basic auth in front of the app: it is not needed with local accounts and would
  block bearer tokens and API keys.
- `SESSION_SECRET`, `WEBHOOK_SECRET_KEY` and `PERSONAL_DATA_KEY` set (each at least 32 random
  characters), stored in a secret store, and included in your disaster-recovery notes (without
  `WEBHOOK_SECRET_KEY` a restored database cannot sign webhooks; without `PERSONAL_DATA_KEY`
  names and e-mail addresses in the audit log are unreadable). Keep `PERSONAL_DATA_KEY` out of
  the database backups.
- `PRIVACY_URL` and `IMPRINT_URL` point to your privacy notice and imprint.
- `WEBHOOK_ALLOW_PRIVATE` unset; `MCP_PUBLIC_URL` and `MCP_ALLOWED_HOSTS` set.
- Rate limits reviewed for your proxy setup (client IPs must reach the app, see "Reverse proxy").
- Backups configured (below).

## Login

`AUTH_METHODS` selects the sign-in methods (ADR-25): `oidc`, `local` or `oidc,local`. Without it,
SpecHub uses `oidc` when `OIDC_ISSUER` and `OIDC_CLIENT_ID` are set and `local` otherwise.
`GET /auth/config` reports the enabled methods; the login page shows a form or button per
method. The dev login is separate (`DEV_LOGIN`, development only).

### Local accounts (e-mail + password)

- Passwords (REQ-1.34): at least 12 characters, not on the bundled list of 20,000 common
  passwords (also in leetspeak or other case; source and licence in
  `packages/core/data/NOTICE.md`), not the e-mail and without context words (product name,
  workspace names, `PASSWORD_CONTEXT_WORDS`); optionally not breached (`PASSWORD_BREACH_CHECK`).
  Stored as scrypt hashes (N=2^17, r=8, p=1, salt per user, parameters in the hash); older hashes
  are upgraded on the next successful sign-in. Hashing needs about 128 MiB per concurrent
  sign-in. Sign-in is rate limited per IP (`RATE_LIMIT_AUTH_MAX`) and an account is locked for
  15 minutes after 10 failed attempts. All failures show the same message.
- **First admin.** While no enabled workspace admin with a local password exists, every start
  logs a one-time setup link (level warn, field `setupUrl`, valid 24 h, single use; a restart
  replaces it):

  ```sh
  docker compose logs app | grep setupUrl
  ```

  Open `<PUBLIC_URL>/setup?token=…`, enter e-mail, name and password; you are signed in as
  workspace admin. Alternatively, with shell access to the container (same environment as the
  app):

  ```sh
  docker compose exec app node packages/server/src/cli.ts create-admin --email admin@example.com --name "Admin"
  ```

  It prints a one-time password link (72 h). The CLI also recovers access: for an existing local
  user it grants admin rights and prints a password reset link.

- **Users** (top bar **Benutzer**, workspace admins): invite by e-mail and name – SpecHub shows a
  one-time invitation link (72 h, single use) to copy and hand over; no e-mail is sent. Further
  actions: new invitation or password reset link (24 h), disable/enable (disabling ends all
  sessions and revokes the user's API keys at once), grant or revoke workspace admin, **Alle
  Sitzungen beenden** for one user and **Sitzungen aller Benutzer beenden** (e.g. after an
  incident; your own session stays; both audited). The last workspace admin keeps the rights and
  admins cannot disable themselves.
- **Own account** (click the name in the top bar, **Konto**): change the password (ends the other
  sessions), **Sitzungen** (REQ-1.37: active sessions with device, sign-in time and last
  activity; end single sessions or all others), personal API keys. Parallel sessions are allowed;
  each ends after `SESSION_TTL_HOURS` or `SESSION_IDLE_MINUTES` without activity.
- **Second factor** (REQ-1.33, ADR-34): under **Konto → Zweiter Faktor** users set up an
  authenticator app (TOTP, RFC 6238: SHA-1, 30 s, 6 digits; QR code or manual key) and/or passkeys
  (WebAuthn; relying party id = host of `PUBLIC_URL`, origin = `PUBLIC_URL`, so `PUBLIC_URL` must
  be the address users open). The first factor yields 10 recovery codes, shown once and stored
  hashed. After the password the sign-in asks for the factor; no session exists before it. Wrong
  codes count towards the lockout (10 failures → 15 minutes) and after 5 wrong codes the password
  has to be entered again; every failure is in the audit log (`user.mfa_failed`) and logged as
  security event `auth.failed`. On **Benutzer**, workspace admins set **Zweiter Faktor – Pflicht
  für** (niemanden / Workspace-Admins / alle lokalen Konten; audited as
  `workspace.settings_updated`): users without a factor must set one up right after the password
  at their next sign-in (running sessions continue). A password reset link does not bypass the
  factor. Lost device without recovery codes: a workspace admin uses **Zweiten Faktor
  zurücksetzen** (removes all factors, ends the user's sessions, audited `user.mfa_reset`).
  Creating an API key, changing factors and resetting another user's factor need a sign-in
  within the last 5 minutes; otherwise SpecHub asks again (second factor, or the password for
  accounts without one; OIDC users sign in again at the provider).
- Links contain a secret: hand them over through a trusted channel. Their query strings and the
  `Referer` header are not written to the request log.
- All user-management actions are in the audit log (`object_type` `user`, workspace level) without
  passwords or tokens.

### Migrating from dev login + proxy basic auth

1. Deploy (migrations `0009`/`0010` run on start). Leave `AUTH_METHODS` unset (→ `local`).
2. Create the first admin with the setup link from the log or with `cli.ts create-admin`. Use the
   e-mail of your existing dev-login account: that user is converted into a local account (same
   user id, all project memberships kept).
3. Invite the other dev-login users under **Benutzer** with their existing e-mail; they are
   converted the same way when they set their password.
4. Set `DEV_LOGIN=false`, restart, and remove the basic auth from the reverse proxy. Agents can
   then reach REST and MCP with their bearer tokens directly.

### Personal API keys

Humans create keys for scripts under **Konto → API-Schlüssel**: name and expiry (1–365 days),
`shu_<prefix>_<secret>`, shown exactly once, only SHA-256 of the secret stored. Send
`Authorization: Bearer shu_…`; the key acts as its user with the user's roles (no
`X-Requested-With` needed). Audit entries written with a key carry its id. Keys can be revoked by
their owner and by workspace admins (**Benutzer → API-Schlüssel**); revoked or expired keys and
keys of disabled users get 401. A key cannot create keys or change the password.

### OIDC / Microsoft Entra ID

SpecHub uses the authorization code flow with PKCE (ADR-6); users are identified by
`(issuer, sub)`, e-mail and name are display data only.

1. Entra admin center -> **App registrations** -> **New registration**.
   - Supported account types: _Accounts in this organizational directory only_ (single tenant).
   - Redirect URI: platform **Web**, URI `<PUBLIC_URL>/auth/callback`, e.g.
     `https://spechub.example.com/auth/callback`. It must match `PUBLIC_URL` exactly (scheme,
     host, port, path).
2. **Certificates & secrets** -> new client secret -> use as `OIDC_CLIENT_SECRET`. Note the
   expiry date and rotate before it ends.
3. **API permissions**: Microsoft Graph delegated `openid`, `profile`, `email` (default
   `OIDC_SCOPES=openid profile email`). Grant admin consent if your tenant requires it.
4. **Token configuration** (optional): add the optional claim `email` to the ID token if users
   have no `email` claim otherwise; SpecHub then falls back to the display name.
5. Configure SpecHub:

   ```sh
   OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0
   OIDC_CLIENT_ID=<application (client) id>
   OIDC_CLIENT_SECRET=<client secret value>
   PUBLIC_URL=https://spechub.example.com
   ```

Use the tenant ID, not `common`/`organizations`: with multi-tenant endpoints the `iss` claim does
not match the discovered issuer.

Other OIDC providers (Keycloak, Authentik, …) work the same way: register a confidential client
with redirect URI `<PUBLIC_URL>/auth/callback` and set `OIDC_ISSUER` to the issuer URL.

### Dev login

- Enabled only with `DEV_LOGIN=true`. `POST /auth/dev-login` with `{ email, displayName }` creates
  or reuses a user and starts a session; the UI shows a dev login form.
- With `NODE_ENV=production` and `DEV_LOGIN=true` the process refuses to start
  (`DEV_LOGIN=true is not allowed with NODE_ENV=production`).
- Intended for local development only; the end-to-end test uses local accounts.

### Agents

Agents authenticate with bearer tokens (`sh_<prefix>_<secret>`) on REST and MCP (ADR-6). Tokens
are created by humans (workspace admins, or project admins for agents in their project) under
**Agenten**, have a mandatory expiry (max. 365 days), are shown exactly once and can be revoked
immediately. Only SHA-256 of the secret is stored. See "Connecting agents (MCP)".

## Roles

Permissions are enforced in the service layer for UI, REST and MCP alike (ADR-8):

| Action                                      | Reader | Contributor | Maintainer | Admin | Agent `read` | Agent `propose`       |
| ------------------------------------------- | ------ | ----------- | ---------- | ----- | ------------ | --------------------- |
| read                                        | ✓      | ✓           | ✓          | ✓     | ✓            | ✓                     |
| create/edit drafts, comment, ask questions  | –      | ✓           | ✓          | ✓     | –            | ✓ (own drafts)        |
| request review, propose decisions           | –      | ✓           | ✓          | ✓     | –            | ✓                     |
| approve revisions, accept/reject decisions  | –      | –           | ✓          | ✓     | –            | –                     |
| plans and tasks                             | –      | ✓           | ✓          | ✓     | –            | claim/update/evidence |
| audit log                                   | –      | –           | ✓          | ✓     | –            | –                     |
| project settings, members, agents, webhooks | –      | –           | –          | ✓     | –            | –                     |

Workspace admins (first admin via setup link or `BOOTSTRAP_ADMIN_EMAIL`) see all projects, manage users, manage agents and verify the audit
chain; they still need a project role to approve. Solo mode (ADR-20) lets a single maintainer
approve own revisions, with recorded overrides.

## Connecting agents (MCP)

The MCP server (`mcp` service, ADR-11) speaks Streamable HTTP at `/mcp` (stateless) and accepts
only agent bearer tokens.

1. A project admin creates an agent under **Agenten**, gives it scope `propose` (or `read`) in
   the project and creates a token (copy it now – it is shown once).
2. Register the server with the agent, e.g. Claude Code:

   ```sh
   claude mcp add --transport http spechub https://mcp.spechub.example.com/mcp \
     --header "Authorization: Bearer sh_abcdefgh_…"
   ```

   Locally with compose: `http://localhost:3001/mcp`. Other MCP clients: URL plus the same
   `Authorization` header. Never commit tokens; use the client's secret storage or an
   environment variable.

3. The agent starts with `list_projects` and `get_context_bundle`; approvals stay with humans
   (there are no approve tools; attempts return `HUMAN_APPROVAL_REQUIRED`/`UNKNOWN_TOOL` with a
   hint to request a review).

Errors are tool results `{ "error": { "code", "message", "hint" } }`, also for unknown tools
(`UNKNOWN_TOOL`) and invalid arguments (`VALIDATION_FAILED`). The same token works for REST
(`Authorization: Bearer …`, description at `/api/v1/openapi.json`).

## Health and readiness

| Endpoint      | Auth | Meaning                                                                                |
| ------------- | ---- | -------------------------------------------------------------------------------------- |
| `GET /health` | none | Liveness: the process is up and serving HTTP. Used by the container `HEALTHCHECK`.     |
| `GET /ready`  | none | Readiness: the database is reachable and migrated (`isReady`). Use for load balancers. |

Restart on failing `/health`; take out of rotation on failing `/ready`. Compose waits for the
`app` health check before starting `mcp`. The MCP server offers the same two endpoints on
`MCP_PORT` (without auth); `/mcp` without a token answers 401 with `WWW-Authenticate: Bearer`.

## Reverse proxy

Run SpecHub behind a TLS-terminating reverse proxy; publish neither the containers' ports nor
Postgres directly.

- Route the UI/REST host (`PUBLIC_URL`) to `app:3000` and the MCP host (`MCP_PUBLIC_URL`) to
  `mcp:3001` (or a path on the same host, e.g. `/mcp` -> `mcp:3001/mcp`).
- Forward `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`, and set `TRUST_PROXY` to the
  proxy's address or subnet (or the hop count, `1` for a single proxy). By default the app
  trusts no proxy (REQ-1.35): the client IP is the socket address, so behind an unconfigured
  proxy all clients share the proxy's IP in rate limits and logs. Never trust addresses that
  clients can reach directly; they could spoof `X-Forwarded-For` and evade per-IP limits.
- MCP responses may stream (SSE): disable response buffering and allow long read timeouts on
  the `/mcp` route.
- Keep request bodies below the app limit (2 MiB; webhook configuration 16 KiB).

Example (Caddy):

```caddyfile
spechub.example.com {
  reverse_proxy app:3000
}
mcp.spechub.example.com {
  reverse_proxy mcp:3001 {
    flush_interval -1
  }
}
```

Example (nginx, MCP location):

```nginx
location /mcp {
  proxy_pass http://mcp:3001/mcp;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_buffering off;
  proxy_read_timeout 300s;
}
```

## Security hardening

- **Headers** (`@fastify/helmet`) on every app response: a Content Security Policy that fits the
  SPA (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'` for editor
  styles; `img-src 'self' data: blob: https:` for Markdown images; `connect-src 'self'`;
  `object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`),
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy:
same-origin`. With an `https:` `PUBLIC_URL` additionally HSTS (1 year) and
  `upgrade-insecure-requests`.
- **Rate limits** (in memory per instance, REQ-1.36): `/auth/*` per client IP
  (`RATE_LIMIT_AUTH_MAX`); `/api/*` per actor (session, agent token, personal API key;
  anonymous: client IP) with separate budgets for reads (`RATE_LIMIT_READ_MAX`), writes
  (`RATE_LIMIT_WRITE_MAX`) and expensive operations (`RATE_LIMIT_EXPENSIVE_MAX`: exports,
  search, context bundles, bulk decisions, OSCAL import, update checks, audit verification);
  MCP per agent token (`RATE_LIMIT_MCP_MAX`, expensive tools `search` and `get_context_bundle`
  on the expensive budget). All per `RATE_LIMIT_WINDOW_SECONDS`. Exceeding answers 429
  `application/problem+json` with code `RATE_LIMITED`, a hint and `Retry-After` (MCP tool
  calls: a tool error with code `RATE_LIMITED`); the app logs `rate_limit.exceeded`. With
  several instances the effective limit multiplies by the instance count.
- **Caching**: every `/api` and `/auth` response carries `Cache-Control: no-store` (REQ-1.35).
- **Session cookie**: `HttpOnly`, `SameSite=Lax`; with an https `PUBLIC_URL` `Secure` and named
  `__Host-spechub_session` (bound to the exact host, `Path=/`). During the transition the
  server still accepts the old name `spechub_session` and removes it at the next sign-in.
- **Outgoing requests** (webhooks, catalog update sources): http(s) only, no redirects,
  private/loopback/link-local/reserved targets blocked at connect time (DNS rebinding safe), and
  optionally only hosts on `OUTBOUND_ALLOWED_HOSTS`.
- **Body limits**: 2 MiB per request (Markdown import included), 16 KiB for webhook
  configuration; larger bodies get 413 `PAYLOAD_TOO_LARGE`.
- **CSRF**: cookie-authenticated writes require `X-Requested-With: spechub` (ADR-6).
- **Security events** (REQ-1.37): dedicated JSON log lines at level `warn` with a field `event`,
  the client IP (`clientIp`) and the request id; never passwords, tokens, cookies or hashes.
  Alert on them in your log system:

  | `event`               | Fields                                                                                              |
  | --------------------- | --------------------------------------------------------------------------------------------------- |
  | `auth.failed`         | `method` (`local`, `oidc`, `dev`, `api_key`, `agent_token`), `accountId` (if known), `reason`       |
  | `account.locked`      | `accountId` (after 10 failed local sign-ins)                                                        |
  | `authz.denied`        | `actor` (`kind`, `id`, `tokenId`), `permission` (if known), `object` (method and path, or MCP tool) |
  | `csrf.missing`        | `method`, `path`, `actor`                                                                           |
  | `rate_limit.exceeded` | `limit`, `path`                                                                                     |

  The MCP server writes `auth.failed` (invalid agent token) and `authz.denied` (refused tool
  call) the same way.

- **Logs** are JSON lines without bodies; `Authorization`, `Cookie`, `Set-Cookie`,
  `X-SpecHub-Signature` and `Proxy-Authorization` headers are redacted, the OIDC callback query
  is dropped. Tests assert that tokens, session cookies, webhook secrets and signatures never
  appear in log lines (AC-1.25.2).
- **MCP**: bearer tokens only, browser `Origin` allowlist (`PUBLIC_URL`, `MCP_PUBLIC_URL`),
  optional `Host` allowlist (`MCP_ALLOWED_HOSTS`).
- **Dependencies and supply chain**: CI runs `npm audit --omit=dev --audit-level=high` and an
  image scan (Trivy) and publishes CycloneDX SBOMs (npm dependencies, image) as artifacts; see
  [security.md](security.md) for the remediation time frames and [SECURITY.md](../SECURITY.md)
  for reporting vulnerabilities.

## Webhooks

Webhooks send domain events of a project as signed HTTP POST requests (REQ-1.24, ADR-12).
Project admins manage them in the project tab **Webhooks** or via
`/api/v1/projects/:key/webhooks` (create, change, delete with `If-Match`, rotate secret, test
ping, delivery log, redeliver). Configuration changes are audited (`webhook.created`,
`webhook.updated`, `webhook.secret_rotated`, `webhook.deleted`), never with the secret.

**Events** (subscribe per webhook):

| Type                                | When                                                                                                    | `data`                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `spec.revision.submitted`           | a revision is submitted for review                                                                      | `spec`, `revision`, `status`                                                           |
| `spec.revision.approved`            | a revision becomes approved (last required approval)                                                    | `spec`, `revision`, `status`, `approvedAt`, `approvedBy`, `supersededRevision`         |
| `decision.accepted`                 | a decision is accepted (also when superseding another)                                                  | `decision`, `title`, `scope`, `supersedes`                                             |
| `decision.rejected`                 | a decision is rejected                                                                                  | `decision`, `title`                                                                    |
| `task.status_changed`               | a task changes status (incl. claim)                                                                     | `task`, `title`, `plan`, `spec`, `from`, `to`, `forced?`                               |
| `catalog.revision.approved`         | a newer revision of a subscribed catalog is approved (upgrade available; the subscription stays pinned) | `catalog`, `revision`, `supersededRevision`, `subscribedRevision`                      |
| `catalog.update_available`          | the update source of a subscribed catalog published a new edition; a draft revision was created         | `catalog`, `revision`, `basedOn`, `version`, `summary` (added/removed/changed/renamed) |
| `compliance.deviation_due`          | a deviation reaches its reminder window (`deviationReminderDays` before the deadline), once             | `catalog`, `control`, `owner`, `ownerId`, `deadline`, `state`                          |
| `compliance.deviation_overdue`      | the day after the deadline of an open deviation (state becomes `overdue`)                               | `catalog`, `control`, `owner`, `ownerId`, `deadline`, `state`                          |
| `compliance.applicability_proposed` | a mapping proposal is created (`propose_mapping`)                                                       | `catalog`, `control`, `proposal`, `status`                                             |
| `webhook.ping`                      | "Test senden" / `POST …/webhooks/:id/ping` only                                                         | `webhook`, `events`                                                                    |

Events are written to the outbox table `domain_events` in the same transaction as the change,
so a rolled-back change never produces an event. Payloads contain keys, ids and the actor –
never spec content. Fetch details with the REST API.

**Request**:

```http
POST /your/hook HTTP/1.1
Content-Type: application/json
User-Agent: SpecHub-Webhook/1
X-SpecHub-Event: spec.revision.approved
X-SpecHub-Delivery: 5f0c…        (stable across retries and redeliveries: deduplicate on it)
X-SpecHub-Timestamp: 1765300000  (Unix seconds of this attempt)
X-SpecHub-Signature: sha256=<hex HMAC-SHA256(secret, timestamp + "." + body)>

{"id":"<event id>","type":"spec.revision.approved","createdAt":"2026-12-09T10:00:00.000Z",
 "project":{"id":"…","key":"SHOP"},"actor":{"kind":"human","label":"Maria","id":"…"},
 "data":{"spec":"SPEC-3","revision":2,"status":"approved","approvedAt":"…","approvedBy":["Maria"],"supersededRevision":1}}
```

**Delivery**: a worker in the app process (`OUTBOX_INTERVAL_MS`; several instances share the
work with `FOR UPDATE SKIP LOCKED`) sends each event at least once. Any 2xx counts as success;
other responses, timeouts (10 s) and connection errors are retried with exponential backoff
(10 s, 20 s, 40 s, … capped at 6 h) for 24 hours, then the delivery is marked failed. Redirects
are not followed. The delivery log (status, attempts, response code, last error) is visible to
project admins; "Erneut senden" queues a delivery again with the same delivery id and a fresh
24-hour window. Receivers must answer quickly (enqueue, then process) and deduplicate by
`X-SpecHub-Delivery`; order is not guaranteed.

**SSRF protection**: only `http`/`https` URLs without credentials; targets that are or resolve
to private, loopback, link-local, CGNAT, multicast or reserved addresses (IPv4 and IPv6,
including IPv4-mapped) are refused at creation and again at connect time on the resolved
address (no DNS rebinding). `WEBHOOK_ALLOW_PRIVATE=true` lifts this for development.

**Secrets**: `whsec_` + 32 random bytes, shown once on creation and on rotation (rotate in the
UI: "Secret erneuern"; the old secret stops working immediately). They are stored AES-256-GCM
encrypted with `WEBHOOK_SECRET_KEY`. If the key is lost or changed, deliveries fail with
"secret cannot be decrypted": restore the old key, or set a new key and rotate the secret of
every webhook.

**Verifying signatures** – reject requests whose signature does not match or whose timestamp is
older than about 5 minutes (replay protection). Always use the raw body bytes.

Node.js (Express):

```js
import crypto from 'node:crypto';
import express from 'express';

const secret = process.env.SPECHUB_WEBHOOK_SECRET; // whsec_…
const app = express();
app.post('/hooks/spechub', express.raw({ type: 'application/json' }), (req, res) => {
  const ts = req.get('X-SpecHub-Timestamp') ?? '';
  const sig = req.get('X-SpecHub-Signature') ?? '';
  const expected =
    'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${req.body}`).digest('hex');
  const fresh = Math.abs(Date.now() / 1000 - Number(ts)) < 300;
  if (
    !fresh ||
    sig.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
  ) {
    return res.sendStatus(401);
  }
  const event = JSON.parse(req.body.toString('utf8'));
  // dedupe on req.get('X-SpecHub-Delivery'), enqueue, answer fast
  res.sendStatus(204);
});
```

Python (Flask):

```python
import hashlib, hmac, os, time
from flask import Flask, abort, request

SECRET = os.environ["SPECHUB_WEBHOOK_SECRET"].encode()  # whsec_…
app = Flask(__name__)

@app.post("/hooks/spechub")
def spechub():
    ts = request.headers.get("X-SpecHub-Timestamp", "")
    sig = request.headers.get("X-SpecHub-Signature", "")
    body = request.get_data()  # raw bytes
    expected = "sha256=" + hmac.new(SECRET, ts.encode() + b"." + body, hashlib.sha256).hexdigest()
    if not ts.isdigit() or abs(time.time() - int(ts)) > 300 or not hmac.compare_digest(sig, expected):
        abort(401)
    event = request.get_json()
    # dedupe on request.headers["X-SpecHub-Delivery"], enqueue, answer fast
    return "", 204
```

## Integration adapters

Adapters for Azure DevOps, GitHub, Jira etc. implement `IntegrationAdapter`
(`packages/core/src/integrations/adapter.ts`: `id`, `onEvent(event)`, optional
`syncExternalRefs(...)`) and are registered at startup with `adapterRegistry.register(...)`
before the worker starts. They receive every domain event from the same outbox with the same
guarantees as webhooks (state in `adapter_deliveries`; at least once, retried for 24 h; throw to
signal a failure). A newly registered adapter also receives events that were committed before
it existed and are still in the outbox. No adapters ship yet; external references (`system`,
`type`, `url`, `external_id`) on specs and tasks are already available.

## Compliance catalogs: OSCAL, templates, update sources

- **Import/export** (REQ-2.7, ADR-24): compliance managers upload OSCAL catalog JSON
  (`oscal-version` 1.0–1.2.x, up to 64 MiB) with `POST /api/v1/catalogs/import` (preview:
  `…/import/preview`, which suggests a free key: the template key when the document is a
  shipped template, else the key of a known standard named in the title, else an acronym of the
  title); every import is a draft revision. `GET
/api/v1/catalogs/{key}/revisions/{n|approved|latest}/export?format=oscal|markdown` writes OSCAL
  1.2.3 with the catalog's licence and attribution (`urn:spechub:oscal` props).
- **Templates** (REQ-2.9, ADR-19): `packages/core/templates/catalogs/` ships the EU AI Act,
  GDPR, NIS 2 Directive and Cyber Resilience Act (EN and DE, built from the Official Journal by
  `scripts/build-eu-ai-act-template.py` and `scripts/build-eu-oj-templates.py`), the BSI-Gesetz
  after the NIS 2 implementation (`BSIG2025`, from gesetze-im-internet.de), BSI Grundschutz++
  (CC BY-SA 4.0), NIST SP 800-53 Rev. 5, CSF 2.0, SSDF 1.1 and AI RMF 1.0 (public domain; the
  latter three from NIST CPRT) and OWASP ASVS 5.0.0 and Top 10 for LLM Applications 2025
  (CC BY-SA 4.0), the accessibility templates WCAG 2.2, BFSG, BFSGV and BITV 2.0 and OWASP
  Secure Coding Practices, each with `NOTICE.md` (source URL, retrieval date, SHA-256,
  licence); the list is in `packages/core/templates/catalogs/NOTICE.md`. Nothing is installed
  automatically, also not on upgrades; a compliance manager installs a template
  (`POST /api/v1/catalogs/templates/{key}/install`) and approves its draft. No ISO content is
  shipped.
- **Update sources** (REQ-2.8): `PUT /api/v1/catalogs/{key}/update-source` (`https` URL of an
  OSCAL catalog JSON, `daily`/`weekly`). The app process checks due sources
  (`CATALOG_UPDATE_INTERVAL_MS`); a changed document creates one draft revision (author "SpecHub
  catalog update check") with the diff against the approved revision and the event
  `catalog.update_available`; while that draft is open no second one is created. "Check now":
  `POST …/update-source/check`. The status of the last check is in `updateSource.lastStatus`.

## Audit log export

The append-only, hash-chained audit log (ADR-9) is visible to maintainers and admins in the UI
(project -> Audit) and exportable:

```sh
# CSV (default) or JSON, filterable by actorKind, actorId, action (prefix), objectType, objectId, from, to
curl -H "Authorization: Bearer $TOKEN" \
  "https://spechub.example.com/api/v1/projects/SHOP/audit/export?format=csv&from=2026-01-01T00:00:00Z" \
  -o shop-audit.csv
# Verify the hash chain (workspace admin)
curl -b "__Host-spechub_session=…" https://spechub.example.com/api/v1/audit/verify
```

The export needs the `audit.read` permission (maintainer or admin; workspace admins). Agent
tokens do not have it. For long-term archiving export regularly and store the files
immutably, or rely on database backups (whole dumps only, the chain spans all projects).

## Personal data (DSGVO, REQ-1.38)

- **Correction (Art. 16):** users change their display name under _Konto_ (`PATCH /api/v1/me`);
  a corrected name is kept when they sign in via OIDC again. Workspace admins correct the
  e-mail address of local accounts under _Benutzer_ (`PATCH /api/v1/admin/users/{id}` with
  `email`; browser session and a recent re-authentication, REQ-1.33). OIDC users
  correct their address at the identity provider. Both changes are audited.
- **Erasure (Art. 17):** disable the user, then _Benutzer_ → _Daten löschen_ and type the exact
  display name (`POST /api/v1/admin/users/{id}/erase` with `{"confirm": "<display name>"}`,
  browser session and a recent re-authentication). The person key is destroyed
  (crypto-shredding, ADR-26): names and e-mail addresses of this person in the audit log read
  "Gelöschte Person (#1a2b3c4d)" in the UI (API marker `Erased person (#1a2b3c4d)`) from then on,
  the hash chain still verifies. Name and e-mail of the account become placeholders; sessions,
  one-time links, API keys, mandates and second factors (TOTP, passkeys, recovery codes) end; labels copied into other tables
  (authors, deciders, approvers, outbox payloads) are replaced. Irreversible. Not covered: free
  text people wrote (spec content, comments, chat quotes), exports, webhook receivers and
  backups – handle those in your erasure process.
- **Audit log encryption:** personal fields of audit entries are encrypted per person
  (AES-256-GCM); person keys are wrapped with a key derived from `PERSONAL_DATA_KEY`. Raw SQL
  on `audit_log` shows `pii1.…` tokens; the UI, REST and exports show clear text while the key
  exists.
- **Key rotation:** set the new value as `PERSONAL_DATA_KEY` and the old one as
  `PERSONAL_DATA_KEY_PREVIOUS`, restart app and mcp, run
  `docker compose run --rm app packages/server/src/cli.ts rotate-personal-data-key`, then remove
  `PERSONAL_DATA_KEY_PREVIOUS` and restart again. Only the person keys are re-wrapped.
- **Verification:** `docker compose run --rm app packages/server/src/cli.ts verify-audit` prints
  `{ ok, checked, firstBrokenId, legacy, head }` (exit code 1 if broken), like
  `GET /api/v1/audit/verify`. `legacy` covers entries converted by migration 0016: `recomputed`
  entries had their original hash recomputed from decrypted content, `erased` ones belong to
  erased persons and are covered by the chain only.
- **Retention (Art. 5):** a daily job deletes ended sessions, finished deliveries, dispatched
  outbox events and used or expired one-time links after `RETENTION_*_DAYS`. Business data and
  the audit log are kept.
- **Information (Art. 13):** set `PRIVACY_URL` and `IMPRINT_URL`; the login page and the footer
  link to them.

## Database

- PostgreSQL 18. Migrations are applied by the app at startup (forward only); a manual run is
  possible with `docker compose run --rm app packages/core/src/db/migrate-cli.ts`.
- Outbox and delivery tables (`domain_events`, `webhook_deliveries`, `adapter_deliveries`),
  sessions and one-time links are cleaned up by the daily retention job (`RETENTION_*`, see
  "Personal data").
- The `postgres:18` image stores data below `/var/lib/postgresql/18/docker`; compose mounts the
  volume at `/var/lib/postgresql`, so major upgrades get a new subdirectory and need
  `pg_upgrade` or dump/restore.

### Database roles

SpecHub separates two roles (REQ-1.35, ADR-9):

| Role              | Variable                 | Used by           | Rights                                                                                                                     |
| ----------------- | ------------------------ | ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| owner (`spechub`) | `MIGRATION_DATABASE_URL` | app at startup    | owns schema and tables; runs migrations, creates and grants the runtime role                                               |
| runtime (`…_app`) | `DATABASE_URL`           | app requests, MCP | `SELECT/INSERT/UPDATE/DELETE` on application tables; `audit_log` only `SELECT/INSERT`; no DDL, no `TRUNCATE`, no `TRIGGER` |

After every migration run the app (as owner) grants the runtime role: usage on schema `public`
(no `CREATE`), DML on all tables, usage on all sequences, and revokes `UPDATE/DELETE` on
`audit_log` and writes on the migration tables. If the runtime role does not exist it is
created with the password from `DATABASE_URL` (the owner needs `CREATEROLE`; the owner of the
`postgres` image is a superuser). The runtime role must not be a superuser and must not own
tables; the app refuses to start otherwise. Because it owns nothing, PostgreSQL refuses
`ALTER`/`DROP` of tables and triggers (e.g. `drop trigger … on audit_log`) for it.

Without `MIGRATION_DATABASE_URL` the role of `DATABASE_URL` migrates and owns everything, as in
earlier versions; the app logs a warning at every start. The MCP server only needs
`DATABASE_URL` and never gets the owner credentials.

**Upgrading an existing installation (one role) to separate roles** – no data migration, the
tables stay with the owner:

1. Back up (`pg_dump`, below).
2. Choose a runtime role name and password, e.g. `spechub_app` and `openssl rand -hex 24`.
3. Set `MIGRATION_DATABASE_URL` to the existing (owner) URL and `DATABASE_URL` to the runtime
   role (compose: `SPECHUB_DB_USER`, `SPECHUB_DB_PASSWORD`; the owner URL is built from
   `POSTGRES_USER`/`POSTGRES_PASSWORD`).
4. Restart (`docker compose up -d`). The log line `migrations up to date` shows
   `runtimeRole: {status: "granted", created: true}`; `/ready` answers 200.
5. Check: `docker compose exec db psql -U spechub_app -d spechub -c 'drop trigger audit_log_append_only on audit_log'`
   must fail with `must be owner of relation audit_log`.

Roll back by setting `DATABASE_URL` to the owner URL again (the runtime role can stay or be
dropped with `drop owned by spechub_app; drop role spechub_app;`).

### TLS to the database

`DATABASE_URL` and `MIGRATION_DATABASE_URL` accept the libpq SSL parameters of `pg`:
`sslmode=verify-full` checks the certificate chain and the host name, e.g.
`postgres://spechub_app:…@db.example.com:5432/spechub?sslmode=verify-full&sslrootcert=/run/secrets/db-ca.pem`
(mount the CA file read-only into the container). Use it whenever the database is reached over
a network; `require` alone does not check the certificate. Inside one compose network (the
default setup) the connection does not leave the host.

### Backup and restore

Logical backups with `pg_dump` (consistent snapshot, no downtime):

```sh
# backup (custom format, compressed)
docker compose exec -T db pg_dump -U spechub -d spechub -Fc > spechub-$(date +%F).dump

# restore into an empty database (stop app and mcp first)
docker compose stop app mcp
docker compose exec -T db dropdb -U spechub spechub
docker compose exec -T db createdb -U spechub spechub
docker compose exec -T db pg_restore -U spechub -d spechub --no-owner < spechub-2026-12-09.dump
docker compose start app mcp
```

The restore runs as the owner; the app grants the runtime role again at its next start.

- Schedule the dump (cron/systemd timer), keep several generations off the host, and test a
  restore regularly.
- The audit log is hash-chained (ADR-9); restore whole dumps only, never partial tables.
- For point-in-time recovery use a managed Postgres or WAL archiving (e.g. pgBackRest); not part
  of this setup.
- Volume snapshots (`spechub_db-data`) are only consistent while `db` is stopped.

### Upgrades and migrations

1. Read the release notes; back up the database (`pg_dump`, above).
2. Pull or build the new image (`docker compose build` or `SPECHUB_IMAGE=…:<version>`).
3. `docker compose up -d`: the new `app` applies pending migrations before it listens and only
   then reports healthy; `mcp` waits for it. Migrations are forward-only and never edited after a
   release (ADR-4); roll back by restoring the backup with the previous image.
4. Check `/ready` (200 once migrations are applied) and the logs (`migrations up to date`).

With several app instances, migrations take a lock; start one instance first, then scale out.

**Upgrading to migration `0016_person_keys` (crypto-shredding, ADR-26).** Set
`PERSONAL_DATA_KEY` first (production refuses to start without it). If the database already has
audit entries, the migration verifies the existing hash chain and aborts (server does not
start) if it is broken; otherwise it encrypts names and e-mail addresses of all entries, keeps
each original hash in `legacy_hash`, re-links them in a new chain and appends the anchor entry
`audit.chain_migrated` with `legacyHeadHash` and `convertedHeadHash`. Before upgrading note the
current head (`select id, hash from audit_log order by id desc limit 1`) and afterwards compare
it with `legacyHeadHash` of the anchor; run `cli.ts verify-audit`. The migration disables the
append-only trigger inside its transaction, so it must run as the table owner: the owner role
of `MIGRATION_DATABASE_URL` when set (REQ-1.35), else `DATABASE_URL` (the default compose
setup). The runtime role never rewrites audit entries; erasure only deletes the person key.

## CI

`.forgejo/workflows/ci.yml` (Forgejo Actions, `runs-on: buildbox`): `npm ci` (lockfile
required), typecheck (`tsc -b`), lint (ESLint), format check (Prettier), tests (Vitest against a
Postgres 18 service, `TEST_DATABASE_URL`), web build, `docker build`, and a compose smoke test
(`docker compose up --wait` with random database passwords: db, app and mcp healthy, runtime
role created). JUnit results are uploaded as artifact `test-results`.

Supply chain (REQ-1.39, details in [security.md](security.md)):

- Job `audit` (light, `runs-on: docker`): `npm audit --omit=dev --audit-level=high` – fails on
  high or critical advisories in production dependencies (AC-1.39.1) – and the CycloneDX SBOM
  of the npm production dependencies (`@cyclonedx/cyclonedx-npm`, from the lockfile), artifact
  `sbom-npm`.
- In job `test`, after `docker build`: CycloneDX SBOM of the image and a full report (Trivy,
  pinned by digest, run as a container on the build box), artifact `sbom-image`, and a Trivy
  gate that fails on fixable high/critical vulnerabilities.
- Pushes of `v*` tags run the workflow too; attach the SBOM artifacts of the tagged run to the
  release.

Job `e2e` (after `test`) runs `scripts/e2e-compose.sh`: a fresh `docker compose up --build
--wait` under its own project name with local accounts (`AUTH_METHODS=local`, `DEV_LOGIN=false`;
the first admin is created with the setup token from the app log and invites the other humans),
the brief's acceptance flow (steps 1–9) plus a sample-data
round-trip check via REST and the MCP client (`npm run test:e2e`, `test/e2e/acceptance.e2e.ts`),
a Playwright UI smoke (`test/e2e/ui-smoke.mjs`: local login, inviting a user and accepting the
link, spec, links panel, coverage, audit), compose logs on failure, then `down -v`.
Locally: `npm ci && bash scripts/e2e-compose.sh` (needs Docker with compose); against an
already running fresh stack (local accounts, sample data seeded):
`APP_URL=… MCP_URL=… E2E_ADMIN_EMAIL=… E2E_ADMIN_PASSWORD=… E2E_SETUP_TOKEN=<token from the log>
npm run test:e2e` (without `E2E_SETUP_TOKEN` the admin signs in with the password).

Tooling note: typescript-eslint does not support the TypeScript 7 API yet. The ESLint setup
lives in the workspace `tools/eslint-config`, which uses its own TypeScript 6 copy for parsing;
type checking uses TypeScript 7 (`tsc -b`).
