---
id: ADR-20
title: Solo mode – self-approval with recorded override
status: Accepted
scope: spec
specs: [SPEC-1]
requirements: [REQ-1.28, REQ-1.14]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-20: Solo mode – self-approval with recorded override

## Context

The tool is also used by a single person. Team rules (author may not approve, open comments
block approval) would make every step impossible to complete alone. Regulated customers still
need the strict default and a visible record whenever rules were relaxed.

## Options

### Only the existing flag "author may approve"

**Pros**

- No new concept.

**Cons**

- Own open comments and blocking questions still block; a solo user must resolve them first
  even when they are notes to self.

### Disable all gates in solo mode

**Pros**

- Fastest.

**Cons**

- Approvals with open points leave no trace of the deliberate decision.

### Project approval mode `team` | `solo` with explicit override and reason (chosen)

**Pros**

- One switch for solo use; every relaxed approval stays traceable.

**Cons**

- One more setting to explain.

## Decision

- New project setting `approvalMode`: `team` (default) or `solo`, changeable by project admins
  only, audited.
- In `solo`: one approval suffices, the author may approve own revisions and accept own
  decisions; unresolved comments and open blocking questions turn from blockers into warnings
  that need `override: { reason }` on the approval. Without a reason the approval is rejected
  with the list of open points.
- The override (reason, open points at that time) is stored with the approval, written to the
  audit entry and shown on the revision as "Freigegeben im Einzelmodus (mit Übersteuerung)".
- Human-only rules are unchanged: agents can never approve or accept, also in solo mode.
- Done tasks without evidence already have the maintainer `force` path (phase 4).

## Consequences

- Exports keep `approved_by`; the override is visible in audit and UI, not in the Markdown
  format.
