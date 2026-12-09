# SpecHub operations guide (draft)

Status: first draft for phase 1. Items marked _(planned)_ depend on code that is not written yet.

## Quick start (local)

```sh
docker compose up --build
```

This starts three containers from one image (ADR-2):

| Service | Port (host) | Command                            | Purpose                                        |
| ------- | ----------- | ---------------------------------- | ---------------------------------------------- |
| `db`    | –           | `postgres:18`                      | PostgreSQL, data in volume `spechub_db-data`   |
| `app`   | 3000        | `node packages/server/src/main.ts` | REST API `/api/v1`, web UI, auth, migrations   |
| `mcp`   | 3001        | `node packages/mcp/src/main.ts`    | MCP server (Streamable HTTP at `/mcp`, ADR-11) |

Start order: `db` healthy -> `app` (applies pending migrations, then listens) healthy -> `mcp`.

Without a `.env` file the defaults are a development setup: `NODE_ENV=development`,
`DEV_LOGIN=true`, `SEED_SAMPLE_DATA=true` (imports `docs/specs` and `docs/decisions` on first
start), Postgres user/password `spechub`/`spechub`. Open <http://localhost:3000> and use the dev
login. **Never expose this setup to a network.**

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

| Variable                | Default                             | Description                                                                                                                           |
| ----------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`              | `development` (image: `production`) | `development`, `test` or `production`. `production` requires OIDC and refuses `DEV_LOGIN`.                                            |
| `DATABASE_URL`          | – (required)                        | PostgreSQL connection URL, e.g. `postgres://user:pass@host:5432/spechub`. Compose derives it from `POSTGRES_*`.                       |
| `PORT`                  | `3000`                              | Listen port of the app (REST + UI).                                                                                                   |
| `MCP_PORT`              | `3001`                              | Listen port of the MCP server.                                                                                                        |
| `PUBLIC_URL`            | `http://localhost:3000`             | Public base URL of the app as browsers see it (scheme, host, optional path). Used for the OIDC redirect URI and links.                |
| `LOG_LEVEL`             | `info`                              | `fatal`, `error`, `warn`, `info`, `debug`, `trace`. Logs are JSON on stdout; spec contents and tokens are never logged.               |
| `DEV_LOGIN`             | `false` (compose: `true`)           | Enables `POST /auth/dev-login` (log in as any e-mail without an IdP). Refused with `NODE_ENV=production`.                             |
| `SESSION_TTL_HOURS`     | `12`                                | Absolute session lifetime.                                                                                                            |
| `SESSION_IDLE_MINUTES`  | `120`                               | Session idle timeout.                                                                                                                 |
| `OIDC_ISSUER`           | –                                   | OIDC issuer URL (discovery via `/.well-known/openid-configuration`). OIDC is enabled when `OIDC_ISSUER` and `OIDC_CLIENT_ID` are set. |
| `OIDC_CLIENT_ID`        | –                                   | Client (application) ID.                                                                                                              |
| `OIDC_CLIENT_SECRET`    | –                                   | Client secret (confidential client). Secret: pass via the environment or a secret store, never commit it.                             |
| `SESSION_SECRET`        | dev: random per process             | Signs the OIDC state cookie. Required in production, at least 32 characters (`openssl rand -hex 32`). Secret.                         |
| `OIDC_SCOPES`           | `openid profile email`              | Requested scopes.                                                                                                                     |
| `BOOTSTRAP_ADMIN_EMAIL` | –                                   | The first user signing in with this e-mail becomes workspace admin (ADR-6). Without it nobody is workspace admin.                     |
| `SEED_SAMPLE_DATA`      | `false` (compose: `true`)           | Import `docs/specs` and `docs/decisions` as sample data on first start _(planned, T-6.3)_.                                            |
| `WEB_DIST`              | image: `/app/packages/web/dist`     | Directory of the built web UI served by the app.                                                                                      |
| `HEALTHCHECK_URL`       | –                                   | Image only: URL probed by the container `HEALTHCHECK` instead of `http://127.0.0.1:$PORT/health`.                                     |

Compose-only variables (see `.env.example`): `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`,
`APP_HOST_PORT`, `MCP_HOST_PORT`, `SPECHUB_IMAGE`, `REQUIRE_LOCKFILE`.

Test-only: `TEST_DATABASE_URL` – PostgreSQL URL with permission to create databases; the test
suite creates and migrates its own databases (ADR-13).

### Production checklist

- `NODE_ENV=production`, `DEV_LOGIN` unset or `false`.
- OIDC configured (`OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`), `PUBLIC_URL` set to
  the external HTTPS URL.
- TLS terminated by a reverse proxy in front of `app` and `mcp`; session cookies are `Secure`.
- Strong, unique `POSTGRES_PASSWORD`; Postgres not published to the network.
- `BOOTSTRAP_ADMIN_EMAIL` set for the first admin, removable afterwards.
- Backups configured (below).

## Login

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
  (`DEV_LOGIN=true is not allowed with NODE_ENV=production`). Production also refuses to start
  without OIDC.
- Intended for local development and the end-to-end test only.

### Agents

Agents authenticate with bearer tokens (`sh_<prefix>_<secret>`) on REST and MCP; tokens are
created by humans in the UI, have a mandatory expiry and can be revoked _(planned, phase 5)_.

## Health and readiness

| Endpoint      | Auth | Meaning                                                                                |
| ------------- | ---- | -------------------------------------------------------------------------------------- |
| `GET /health` | none | Liveness: the process is up and serving HTTP. Used by the container `HEALTHCHECK`.     |
| `GET /ready`  | none | Readiness: the database is reachable and migrated (`isReady`). Use for load balancers. |

Restart on failing `/health`; take out of rotation on failing `/ready`. Compose waits for the
`app` health check before starting `mcp`.

## Database

- PostgreSQL 18. Migrations are applied by the app at startup (forward only); a manual run is
  possible with `docker compose run --rm app packages/core/src/db/migrate-cli.ts`.
- The `postgres:18` image stores data below `/var/lib/postgresql/18/docker`; compose mounts the
  volume at `/var/lib/postgresql`, so major upgrades get a new subdirectory and need
  `pg_upgrade` or dump/restore.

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

- Schedule the dump (cron/systemd timer), keep several generations off the host, and test a
  restore regularly.
- The audit log is hash-chained (ADR-9); restore whole dumps only, never partial tables.
- For point-in-time recovery use a managed Postgres or WAL archiving (e.g. pgBackRest); not part
  of this setup.
- Volume snapshots (`spechub_db-data`) are only consistent while `db` is stopped.

## CI

`.forgejo/workflows/ci.yml` (Forgejo Actions, `runs-on: buildbox`): `npm ci` (lockfile
required), typecheck (`tsc -b`), lint (ESLint), format check (Prettier), tests (Vitest against a
Postgres 18 service, `TEST_DATABASE_URL`), web build, `docker build`, and a compose smoke test
(`docker compose up --wait`: db, app and mcp healthy). JUnit results are uploaded as artifact
`test-results`.

Tooling note: typescript-eslint does not support the TypeScript 7 API yet. The ESLint setup
lives in the workspace `tools/eslint-config`, which uses its own TypeScript 6 copy for parsing;
type checking uses TypeScript 7 (`tsc -b`).
