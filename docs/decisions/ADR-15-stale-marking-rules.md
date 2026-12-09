---
id: ADR-15
title: Rules for stale plans and tasks (assumption)
status: Proposed
scope: spec
specs: [SPEC-1]
requirements: [REQ-1.11, REQ-1.9]
decider: null
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-15: Rules for stale plans and tasks (assumption)

## Context

The brief says plans and tasks whose linked requirements changed are marked stale, but not
how staleness ends or whether plans move to the new revision.

## Decision

- On approval of revision N, every plan bound to an earlier revision of the spec is marked
  stale. A task is stale if any linked requirement or acceptance criterion changed (text or
  priority) or was removed between the plan's revision and N; the change set is stored.
- Staleness is resolved by a human or `propose` agent with "rebase to revision N": links are
  re-validated (removed IDs must be unlinked), the task's revision pointer moves to N and the
  stale flag clears. Done tasks also become stale; their evidence stays.
- A plan is rebased when all its tasks are rebased (or explicitly by a human).

## Consequences

- `get_context_bundle` always renders requirement text of the latest approved revision and
  shows a warning with the diff when the task is stale.
