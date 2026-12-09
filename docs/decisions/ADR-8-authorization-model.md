---
id: ADR-8
title: Authorization model for humans and agents, enforced in the service layer
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.14, REQ-1.16, REQ-1.17]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-8: Authorization model for humans and agents, enforced in the service layer

## Context

"Agents propose, humans approve" must hold for UI, REST and MCP alike.

## Decision

- Every service call takes an `Actor` (`human` with user id, or `agent` with agent id and
  token id). Permission checks live only in `core` services; adapters never decide.
- Permission matrix (project scope):

| Action | Reader | Contributor | Maintainer | Admin | Agent `read` | Agent `propose` |
|---|---|---|---|---|---|---|
| read | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| create/edit draft, comment, ask question | – | ✓ | ✓ | ✓ | – | ✓ (own drafts) |
| request review | – | ✓ | ✓ | ✓ | – | ✓ |
| approve revision, accept/reject ADR | – | – | ✓ | ✓ | – | – |
| propose ADR | – | ✓ | ✓ | ✓ | – | ✓ |
| plans, tasks (create/edit) | – | ✓ | ✓ | ✓ | – | claim/update/evidence |
| project settings, roles, agents, webhooks | – | – | – | ✓ | – | – |

- Approval actions check `actor.kind === 'human'` first and return a dedicated error code
  `HUMAN_APPROVAL_REQUIRED` with a hint ("request a review instead").
- Workspace admins can manage projects and agents; they still need a project role to approve.

## Consequences

- Unit tests cover the full matrix per service operation.
