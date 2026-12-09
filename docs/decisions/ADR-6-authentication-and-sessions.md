---
id: ADR-6
title: OIDC login with server-side sessions and a guarded dev login
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.16, REQ-1.17]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-6: OIDC login with server-side sessions and a guarded dev login

## Context

Humans sign in via generic OIDC (target Entra ID). A dev login must be enableable by
environment variable but impossible in production. Agents use API tokens.

## Options

### JWT sessions in cookies

**Pros**

- Stateless.

**Cons**

- No immediate revocation.

### Server-side sessions in PostgreSQL (chosen)

**Pros**

- Immediate logout/revocation, auditable.

**Cons**

- One DB lookup per request (cached briefly).

## Decision

- Authorization code flow with PKCE via `openid-client`; issuer discovery from
  `OIDC_ISSUER`. Users are matched by `(issuer, sub)`; e-mail and name are display data.
- Session id in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie; session rows in Postgres with
  idle and absolute timeouts. CSRF: state-changing UI requests require a custom header that
  only same-origin JavaScript can set plus `SameSite`.
- Dev login: enabled only if `DEV_LOGIN=true`. If `NODE_ENV=production` and `DEV_LOGIN=true`,
  the process exits at startup with an explanatory error.
- Agent tokens: format `sh_<prefix>_<secret>`, stored as SHA-256 of the secret plus prefix
  for lookup; expiry mandatory (max. 365 days); revocation per token; constant-time compare.
- The first user to sign in becomes workspace admin only if `BOOTSTRAP_ADMIN_EMAIL` matches;
  otherwise users start without project roles.

## Consequences

- REST accepts either a session (UI) or a bearer agent token; MCP only bearer tokens.
