# SpecHub security documentation

Status: 2026-12-15, REQ-1.39 (self-assessment 2026-12-15, ADR-33). This document is the
reference for operators and auditors: what SpecHub protects, with which cryptography, what it
logs, where its resource limits are, and how vulnerabilities are handled. Operating details
(variables, proxy, backups) are in [operations.md](operations.md); reporting vulnerabilities in
[SECURITY.md](../SECURITY.md).

Sections marked _(REQ-1.3x, in progress)_ describe requirements that are implemented in
parallel and are updated with their merge.

## 1. Crypto inventory

All primitives come from `node:crypto` (OpenSSL of the Node.js 24 runtime). SpecHub implements
no cryptography of its own.

| Purpose                               | Algorithm / format                                                                                             | Key / secret                                 | Where                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------- |
| Passwords of local accounts           | scrypt (N=2^15, r=8, p=1, 16-byte salt, 64-byte key), encoded with its parameters; constant-time compare       | per-password salt                            | `packages/core/src/passwords.ts`                     |
| Session tokens                        | 32 random bytes (base64url); stored as SHA-256                                                                 | –                                            | `services/users.ts`                                  |
| Agent tokens `sh_…`, API keys `shu_…` | 40-bit public prefix + 32 random bytes; stored as SHA-256, constant-time compare                               | –                                            | `services/agents.ts`, `services/api-keys.ts`         |
| One-time links (setup, invite, reset) | 32 random bytes; stored as SHA-256; single use; 24 h / 72 h / 24 h                                             | –                                            | `services/accounts.ts`                               |
| OIDC sign-in                          | Authorization code + PKCE (S256), `state` and `nonce`; state cookie signed (HMAC-SHA256)                       | `SESSION_SECRET`                             | `packages/server/src/auth.ts`                        |
| Webhook signing secrets at rest       | AES-256-GCM, 96-bit random IV, format `v1.<iv>.<tag>.<ct>`; key = SHA-256(`WEBHOOK_SECRET_KEY`)                | `WEBHOOK_SECRET_KEY`                         | `integrations/secrets.ts`                            |
| Webhook signatures                    | HMAC-SHA256 over `<timestamp>.<body>` (`X-SpecHub-Signature: sha256=…`)                                        | per-webhook secret `whsec_…`                 | `integrations/secrets.ts`                            |
| Audit log integrity                   | SHA-256 hash chain over canonical JSON of each entry (ADR-9)                                                   | – (integrity, not authenticity)              | `packages/core/src/audit.ts`                         |
| Personal fields in the audit log      | AES-256-GCM per person (random 96-bit IV, person id as AAD); format-2 entries hash only ciphertext (ADR-26)    | person key (256 bit, random)                 | `packages/core/src/personal-data.ts`, `audit-pii.ts` |
| Person key wrapping                   | AES-256-GCM (person id as AAD); KEK = HKDF-SHA256 of `PERSONAL_DATA_KEY` (info `spechub/personal-data/kek/v1`) | `PERSONAL_DATA_KEY`                          | `packages/core/src/personal-data.ts`                 |
| OSCAL content fingerprints, SoA UUIDs | SHA-256 (change detection), UUIDv5 (SHA-1, name-based IDs, not a security function)                            | –                                            | `services/catalog-oscal.ts`, `oscal/soa.ts`          |
| Rate-limit keys of sessions           | SHA-256 prefix of the session token (never the token itself)                                                   | –                                            | `packages/core/src/rate-limit.ts`                    |
| TOTP secrets at rest (REQ-1.33)       | 20 random bytes; AES-256-GCM, 96-bit IV, user id as AAD; key = HKDF-SHA-256                                    | `MFA_SECRET_KEY` (fallback `SESSION_SECRET`) | `services/mfa.ts`                                    |
| TOTP codes                            | RFC 6238: HMAC-SHA-1, 30 s, 6 digits, ±1 step; each step once per user                                         | TOTP secret                                  | `packages/core/src/totp.ts`                          |
| Passkeys (WebAuthn)                   | `@simplewebauthn/server`; rp id/origin from `PUBLIC_URL`; ES256/EdDSA/RS256; challenges single use, 10 min     | credential public keys                       | `services/mfa.ts`                                    |
| Recovery codes, MFA challenges        | 80-bit codes / 32 random bytes; stored as SHA-256; single use                                                  | –                                            | `services/mfa.ts`                                    |
| Transport                             | TLS at the reverse proxy (HSTS 1 year); database: `sslmode=verify-full` when reached over a network            | proxy / database certificates                | operations.md                                        |

Crypto-shredding (REQ-1.38, ADR-26): erasing a person deletes the wrapped person key
(`person_keys`, tombstone row); the ciphertext stays in the append-only audit log and the hash
chain keeps verifying. Second factor details: docs/contracts/accounts.md (REQ-1.33).

**Limits of erasure (accepted, REQ-1.38):** crypto-shredding covers names and e-mail addresses
in audit entries, the user row and label columns. Free text people wrote (spec content, comments,
chat quotes, decision documents) and copies outside SpecHub (exports, webhook receivers,
backups) are not covered; the operator handles them in a manual erasure process (search the
person's name in the UI, edit or redact drafts, delete exports, let backups age out with their
rotation, notify webhook receivers). Name-only label columns are replaced where they equal the old
display name, even if another person has the same name.

### Key lifecycle

| Secret                              | Generation                             | Storage                                                                                                                           | Rotation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SESSION_SECRET`                    | `openssl rand -base64 48` (≥ 32 chars) | secret store / `.env` (mode 600), never in the repository                                                                         | Any time: set the new value and restart app instances. Effect: OIDC sign-ins in progress (≤ 10 min) fail once and must be restarted; sessions are not affected (they are random tokens in the database). Without `MFA_SECRET_KEY` the TOTP secrets are encrypted with a key derived from `SESSION_SECRET`: rotating it then makes every authenticator app unusable (users sign in with a passkey or recovery code and set the app up again, or an admin resets their factor) – set `MFA_SECRET_KEY` in production. Rotate at least yearly and immediately on suspected disclosure. |
| `WEBHOOK_SECRET_KEY`                | `openssl rand -base64 48` (≥ 32 chars) | secret store, part of the disaster-recovery notes                                                                                 | Stored webhook secrets are encrypted with it, so a new key cannot decrypt them: (1) note the webhooks, (2) set the new key and restart, (3) for every webhook rotate its secret in the UI/API (`POST …/webhooks/{id}/rotate-secret`) and give receivers the new secret, (4) deliveries fail until step 3. Rotate on suspected disclosure and on staff changes.                                                                                                                                                                                                                     |
| Webhook secrets `whsec_…`           | server, 32 random bytes                | encrypted (AES-256-GCM)                                                                                                           | Per webhook via "rotate secret" (old secret invalid immediately).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Agent tokens, API keys              | server, shown once                     | SHA-256 only                                                                                                                      | Expire (max. 365 days); revoke and create new ones in the UI. Compromise: revoke at once; audit log shows the token id of every action.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Sessions                            | server                                 | SHA-256 only                                                                                                                      | Absolute lifetime `SESSION_TTL_HOURS`, idle `SESSION_IDLE_MINUTES`; logout and "end other sessions" delete them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `MFA_SECRET_KEY`                    | `openssl rand -base64 48` (≥ 32 chars) | secret store, part of the disaster-recovery notes                                                                                 | TOTP secrets are encrypted with it; a new key cannot decrypt them. Rotation: announce it, set the new key and restart; every user with an authenticator app then signs in with a passkey or recovery code (or an admin resets the factor) and sets the app up again. Rotate on suspected disclosure.                                                                                                                                                                                                                                                                               |
| `PERSONAL_DATA_KEY`                 | `openssl rand -base64 48` (≥ 32 chars) | secret store, backed up separately from database dumps (dump plus key reveals the personal data; the dump alone shows ciphertext) | Required in production. Rotation: new value in `PERSONAL_DATA_KEY`, old one in `PERSONAL_DATA_KEY_PREVIOUS`, restart app and mcp, `cli.ts rotate-personal-data-key` (re-wraps all person keys), remove the old value, restart. Loss: personal fields of the audit log read "Unreadable (#…)" (UI: "Nicht lesbar"); the chain still verifies. Rotate on suspected disclosure.                                                                                                                                                                                                       |
| Person keys (`person_keys`)         | server, 32 random bytes per person     | database, wrapped with the KEK                                                                                                    | Not rotated, only re-wrapped with a new KEK. Destroyed on erasure (REQ-1.38).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Database passwords (owner, runtime) | `openssl rand -hex 24`                 | `.env` / secret store                                                                                                             | `alter role … password …` as owner, update `.env`, restart app and MCP (runtime) or app (owner).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `OIDC_CLIENT_SECRET`                | identity provider                      | secret store                                                                                                                      | Per IdP policy (Entra ID: before expiry); set the new value and restart.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| TLS certificates                    | reverse proxy (ACME)                   | proxy                                                                                                                             | Automatic renewal by the proxy.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Secrets are never logged: the logger redacts `Authorization`, `Cookie`, `Set-Cookie`,
`X-SpecHub-Signature`, `Proxy-Authorization` and `Referer` and drops the query of secret-bearing
pages; tests assert this (AC-1.25.2).

## 2. Data classification

| Class                                            | Examples                                                                                                 | Protection need (C / I / A) | Measures                                                                                                          | Retention                                                                                                                          |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Secrets** (strictly confidential)              | password hashes, token/session hashes, encrypted webhook secrets, `SESSION_SECRET`, `WEBHOOK_SECRET_KEY` | very high / high / normal   | hashed or encrypted at rest, never logged or exported, no-store responses                                         | until revoked/expired; session rows until expiry                                                                                   |
| **Personal data**                                | names, e-mail addresses, IdP subject, session metadata, client IPs in logs                               | high / high / normal        | access by role; correction and erasure per REQ-1.38 (ADR-26); names/e-mails in the audit log encrypted per person | account lifetime; logs per operator policy (recommendation: 30 days)                                                               |
| **Specification content** (confidential)         | specs, decisions, plans, tasks, comments, questions, evidence links, working agreements                  | high / high / high          | project roles and agent scopes (ADR-8), not in logs, TLS                                                          | for the lifetime of the project; approved revisions are immutable                                                                  |
| **Compliance data** (confidential)               | catalogs (licensed control texts), mappings, deviations, SoA                                             | high / high / normal        | licence flags (ADR-19), compliance manager role                                                                   | for the lifetime of the workspace                                                                                                  |
| **Audit log** (confidential, integrity-critical) | who did what when, before/after documents                                                                | high / very high / high     | append-only (trigger), hash chain, runtime DB role cannot alter it (REQ-1.35), export only with `audit.read`      | unlimited (ADR-9); personal fields encrypted per person, crypto-shredding on erasure (REQ-1.38, ADR-26)                            |
| **Technical operating data**                     | outbox events, webhook/adapter deliveries, one-time links, rate-limit counters (memory)                  | normal / normal / normal    | no secrets inside; deliveries store status and short error only                                                   | daily retention job (REQ-1.38): sessions 7 days after their end, outbox/deliveries 30 days, one-time links 30 days (`RETENTION_*`) |

## 3. Logs and security events

The app and the MCP server write JSON lines to stdout (pino). No request or response bodies, no
spec contents, no tokens or passwords.

| Source            | Content                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| request log (app) | method, path (secret query dropped), status, duration, request id, client IP (`TRUST_PROXY`)                                                |
| MCP               | `mcp request` (method, status, agent id, token id, request id), `tool call` (tool, ok/code, duration)                                       |
| startup           | configuration warnings (dev login, generated session secret, private webhooks, missing role split), applied migrations, runtime role status |
| sign-in           | `local login`, `oidc login`, `dev login`, `password set via link`, `first admin set up` (user id only)                                      |
| workers           | outbox deliveries (event type, status, short error), catalog update checks, deviation job                                                   |

Security events with a fixed `event` field:

| Event                                                       | Fields                                                  | Since           |
| ----------------------------------------------------------- | ------------------------------------------------------- | --------------- |
| `rate_limit.exceeded`                                       | limit, actor kind (session/token/apikey/ip), tool (MCP) | REQ-1.36        |
| `auth.failed`, `authz.denied`, CSRF missing, account locked | see REQ-1.37                                            | _(in progress)_ |

Business events (approvals, role changes, token creation and revocation, exports of the audit
log, webhook changes) are recorded in the audit log, not only in the process log.
Recommendation: ship stdout to a central log store with alerts on bursts of
`rate_limit.exceeded` and `auth.failed`.

## 4. Resource-intensive functions and limits

| Function                                                                                                                                                                | Limit                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| every `/api` request                                                                                                                                                    | per actor and window: reads `RATE_LIMIT_READ_MAX` (1200), writes `RATE_LIMIT_WRITE_MAX` (300)                                   |
| exports (spec, decision, catalog, audit, SoA), search, context bundles, bulk proposal/chat decisions, OSCAL import and preview, update-source check, audit verification | `RATE_LIMIT_EXPENSIVE_MAX` (60) per actor and window, own budget                                                                |
| sign-in endpoints                                                                                                                                                       | `RATE_LIMIT_AUTH_MAX` (30) per client IP; account lockout after 10 failures for 15 min                                          |
| MCP                                                                                                                                                                     | `RATE_LIMIT_MCP_MAX` (600) requests per token, `search`/`get_context_bundle` on the expensive budget                            |
| request bodies                                                                                                                                                          | 2 MiB default; webhooks 16 KiB; chat decisions 64 KiB; working agreement 256 KiB; catalog revisions 32 MiB; OSCAL import 65 MiB |
| outgoing webhooks                                                                                                                                                       | 10 s timeout, 64 KiB response read, no redirects, SSRF guard, `OUTBOUND_ALLOWED_HOSTS`                                          |
| catalog update fetch                                                                                                                                                    | 60 s timeout, 64 MiB, https only, no redirects, SSRF guard, `OUTBOUND_ALLOWED_HOSTS`                                            |
| list endpoints                                                                                                                                                          | page sizes capped (audit 200, search 100, inbox 50 per kind, proposals 1000)                                                    |
| password hashing                                                                                                                                                        | scrypt with bounded memory (128 MiB max), password length ≤ 256                                                                 |

All rate-limit counters are kept in memory per instance (window `RATE_LIMIT_WINDOW_SECONDS`).

## 5. Vulnerability management

- **Sources**: `npm audit` (GitHub advisory database) for production dependencies, Trivy for the
  container image (Debian packages and Node.js packages), Forgejo/GitHub notifications, reports
  via [SECURITY.md](../SECURITY.md).
- **CI gates** (`.forgejo/workflows/ci.yml`): job `audit` fails on high or critical advisories
  in production dependencies (`npm audit --omit=dev --audit-level=high`, AC-1.39.1); the image
  scan fails on fixable high or critical findings.
- **SBOM**: every CI run produces CycloneDX SBOMs for the npm production dependencies
  (`@cyclonedx/cyclonedx-npm`) and for the image (Trivy) as artifacts `sbom-npm` and
  `sbom-image`; releases attach the SBOMs of the tagged run (CRA Annex I part II no. 1).
- **Remediation time frames** from publication of a fix (or from knowledge of the
  vulnerability if SpecHub is affected and a workaround exists):

  | Severity (CVSS)     | Time frame                            |
  | ------------------- | ------------------------------------- |
  | critical (9.0–10.0) | 7 days                                |
  | high (7.0–8.9)      | 30 days                               |
  | medium (4.0–6.9)    | next regular release, at most 90 days |
  | low                 | next regular release                  |

  A finding that does not affect SpecHub (code path not used) is documented with the
  reason instead (VEX statement in the release notes) and the dependency is updated with the
  next release.

- **Image hygiene**: the runtime image installs current Debian security updates at build time
  and contains no package managers (npm, corepack, yarn removed); rebuild at least monthly to
  pick up base-image fixes.
