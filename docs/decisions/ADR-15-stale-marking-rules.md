---
id: ADR-15
title: Rules for stale plans and tasks (assumption)
status: Accepted
scope: spec
specs: [SPEC-1]
requirements: [REQ-1.11, REQ-1.9]
decider: mupf-dev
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
- Stale marking runs inside the approval transaction. Besides the approval entry
  (`spec.revision_approved`) the approval appends one `plan.marked_stale` audit entry per
  plan bound to an older revision; before/after name the affected tasks and the stored
  change sets.
- Marking a task stale bumps its version, so an edit based on the earlier state fails with
  a version conflict and shows the new stale state.
- A task created on, or relinked in, a plan that is behind the latest approved revision gets
  its stale state computed immediately from its own links.
- Rebasing a plan is refused while a task of the plan is stale, unless a maintainer forces
  it; non-stale tasks of the plan move to the new revision with it. The plan is not rebased
  automatically when its last stale task is rebased.
