---
id: ADR-7
title: Immutable revisions with stable requirement IDs and parallel drafts
status: Accepted
scope: spec
specs: [SPEC-1]
requirements: [REQ-1.3, REQ-1.4, REQ-1.5, REQ-1.6, REQ-1.11, REQ-1.20]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-7: Immutable revisions with stable requirement IDs and parallel drafts

## Context

Approved revisions are immutable; agents create change proposals; humans edit drafts. The
brief does not say whether several drafts may exist at the same time.

## Options

### Exactly one open draft per spec

**Pros**

- Simple.

**Cons**

- An agent proposal would block or overwrite human work in progress.

### Parallel drafts, each based on an approved revision (chosen)

**Pros**

- `propose_spec_change` never touches someone else's draft.
- Approval is safe: a draft can only be approved if its base is still the latest approved
  revision; otherwise the author creates a new draft from the latest approved revision.

**Cons**

- Competing drafts must be reconciled by hand.

## Decision

- A revision is a full snapshot: sections plus requirement and acceptance-criterion rows.
  Rows carry the stable ID; identity across revisions is the ID, not the row.
- Requirement and criterion numbers come from per-spec counters and are never reused, also
  not across parallel drafts.
- Revision numbers are sequential per spec, allocated at creation.
- Only `Draft` revisions are editable (by author and contributors+, agents only their own
  proposals). `In Review` is frozen; withdrawing returns it to `Draft` and invalidates
  approvals.
- Approval of revision N sets the previously approved revision to `Superseded` in the same
  transaction. Other open drafts keep their status and are flagged "base outdated".
- Change detection (diff, stale marking) compares normalised text and priority per ID.

## Consequences

- The latest approved revision is unique per spec and is what `get_spec` returns by default.
