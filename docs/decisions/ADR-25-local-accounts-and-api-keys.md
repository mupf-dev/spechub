---
id: ADR-25
title: Local user accounts, user management and personal API keys alongside OIDC
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.16, REQ-1.17, REQ-1.19]
decider: mupf-dev
date: 2026-12-10
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-25: Local user accounts, user management and personal API keys alongside OIDC

## Context

The brief names generic OIDC (target Entra ID) for humans. Installations without an identity
provider (small teams, test and demo instances) currently need a reverse-proxy basic auth in front
of the dev login, which also blocks bearer tokens for agents. Humans also need API keys for scripts.

## Options

### OIDC only

**Pros**

- One identity source, as in the brief.

**Cons**

- No usable installation without an identity provider.

### Local accounts as an additional, configurable login method (chosen)

**Pros**

- Works without an identity provider; OIDC stays the recommended method for organisations.

**Cons**

- Password handling becomes our responsibility.

## Decision

- Login methods are configured explicitly: `AUTH_METHODS=oidc,local` (any non-empty subset). The
  dev login stays development-only and is refused in production as before.
- Local accounts: e-mail + password, scrypt hashes (node:crypto) with per-user salt, minimum length
  12, breached/simple password check by length and a small deny list, login rate limiting, account
  lockout after repeated failures, sessions as before (ADR-6). Optional TOTP second factor later.
- User management for workspace admins: invite users (one-time invitation link, 72 h), disable or
  re-enable, reset password (one-time link), make workspace admin; users change their own password.
  The first admin is created with a one-time setup token printed to the log at first start when no
  admin exists (or via `BOOTSTRAP_ADMIN_EMAIL` for OIDC).
- Personal API keys for humans: like agent tokens (prefix + SHA-256 hash, expiry ≤ 365 days,
  revocable, shown once), acting as the human with the human's roles; audited with key id. Agents
  keep their own identities and tokens (ADR-6/ADR-8).
- With local login and no dev login, a reverse-proxy basic auth is no longer needed.

## Consequences

- The brief's OIDC requirement is extended, not replaced; production can run OIDC only.
- Security tests cover hashing, lockout, rate limits, invitation and reset tokens (single use,
  expiry) and that passwords/keys never appear in logs or audit.
