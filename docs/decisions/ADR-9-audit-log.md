---
id: ADR-9
title: Append-only audit log written in the same transaction
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.18]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-9: Append-only audit log written in the same transaction

## Options

### Database triggers capture all changes

**Pros**

- Cannot be forgotten.

**Cons**

- Triggers do not know the actor (would need session variables) or the domain action.

### Service layer writes audit entries in the same transaction (chosen)

**Pros**

- Domain action names (`spec.revision.approved`), actor and token known; before/after as
  domain JSON.

**Cons**

- A missing audit call is a bug; mitigated by a single `withAudit()` helper and tests.

## Decision

Table `audit_log` (id, at, project_id, actor_kind, user_id, agent_id, token_id, action,
object_type, object_id, before jsonb, after jsonb, request_id). A trigger raises an exception
on UPDATE, DELETE and TRUNCATE; the application DB role has no privilege to drop the trigger
in production (migrations run with a separate owner role where configured). Each entry stores
`prev_hash` and `hash` (SHA-256 chain) so tampering is detectable by a verify endpoint.

## Consequences

- Audit entries contain spec content (before/after) – this is in the database, never in
  logs.
