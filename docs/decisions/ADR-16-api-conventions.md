---
id: ADR-16
title: REST conventions – errors, pagination, optimistic locking
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.19, REQ-1.20]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-16: REST conventions – errors, pagination, optimistic locking

## Decision

- Errors: RFC 9457 `application/problem+json` with `type`, `title`, `status`, `detail`,
  plus `code` (stable machine code, e.g. `HUMAN_APPROVAL_REQUIRED`) and `hint` (what to do
  instead). MCP tool errors reuse `code`, `detail` and `hint`.
- Pagination: cursor-based (`?limit=&cursor=`), response `{ items, nextCursor }`.
- Optimistic locking: every mutable object has an integer `version`; GET returns
  `ETag: "<version>"`; PATCH/PUT/DELETE require `If-Match` (428 if missing, 412 if stale).
  MCP write tools accept an optional `expectedVersion`.
- IDs in URLs are the human-readable keys (`/projects/SPECHUB/specs/SPEC-1`).
