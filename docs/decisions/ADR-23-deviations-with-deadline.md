---
id: ADR-23
title: Deviations as applicability status with owner, deadline and approval
status: Accepted
scope: spec
specs: [SPEC-2]
requirements: [REQ-2.13, REQ-2.4, REQ-2.5]
decider: mupf-dev
date: 2026-12-10
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-23: Deviations as applicability status with owner, deadline and approval

## Context

Teams accept temporary non-compliance (an unfixed advisory until a date, a control that will
only be met in a later release). SPEC-2 only knows `applicable` and `not applicable`, so such
exceptions end up as "not applicable" with the deadline hidden in free text, or in separate
registers that the statement of applicability cannot show.

## Options

### "Not applicable" with the deadline in the justification

**Pros**

- No model change.

**Cons**

- Deadlines cannot be evaluated; the SoA misstates the control as out of scope.

### Separate exception register linked to controls

**Pros**

- Flexible fields.

**Cons**

- A second place next to the applicability decision; coverage needs to join both.

### Third applicability status `deviation` (chosen)

**Pros**

- One place per control; coverage, SoA, bundle and events read the same record.

**Cons**

- A small state machine with a time-based transition.

## Decision

Applicability status becomes `applicable | not_applicable | deviation`. A deviation stores
justification, owner (human project member), deadline (date, today < deadline ≤ today + 365
days), optional ADR and follow-up task, and a state `proposed | approved | overdue | closed`.
Approval is human-only. Who approves is configurable per project (`deviationApproval`):
`maintainer` (default; project maintainer+), `compliance_manager` (workspace role) or `both`
(four-eyes: one of each). In solo mode the owner may approve their own deviation.
Extending the deadline is a new approval. A daily job in the server process emits
`compliance.deviation_due` once per deviation when the reminder window (project setting,
default 14 days) starts, and on the day after the deadline sets `overdue` and emits
`compliance.deviation_overdue`; both go through the outbox (ADR-12) and the audit log with
actor `system`. Setting the control to `applicable` or `not_applicable` closes the deviation.

## Consequences

- Coverage gets statuses `deviation` and `deviation_overdue`; overdue counts as a gap.
- The OSCAL SoA export carries status, owner and deadline as properties (ADR-24).
- The time-based transition is written by the existing `system` actor; no human is implied.
