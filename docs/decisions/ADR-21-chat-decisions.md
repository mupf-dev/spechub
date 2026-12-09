---
id: ADR-21
title: Decisions taken in a chat with an agent – pending confirmation or delegated mandate
status: Accepted
scope: spec
specs: [SPEC-1]
requirements: [REQ-1.29, REQ-1.14, REQ-1.28]
decider: mupf-dev
date: 2026-12-10
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-21: Decisions taken in a chat with an agent – pending confirmation or delegated mandate

## Context

Humans often decide while working with an agent in a console ("ja, abnehmen"). Human-only actions
(approve, accept) were refused for agents, so every such decision had to be repeated by hand in the
UI. The decision must still be attributable to the human and provable for regulated customers.

## Options

### Keep refusing agents

**Pros**

- Strongest separation.

**Cons**

- Duplicate work; decisions taken in chat get lost.

### Pending chat decisions with later confirmation

**Pros**

- The human still performs the binding act (one click, batch possible).

**Cons**

- One extra step.

### Delegated mandate

**Pros**

- Immediate effect, no extra step.

**Cons**

- The binding act is performed by the agent on the human's behalf; needs strong traceability.

## Decision

Both, chosen per project with setting `chatDecisions`: `off`, `confirm` (default in team mode) or
`delegation` (only allowed in solo mode). Agents record decisions with the quoted human statement.
In `confirm` mode they become pending chat decisions that the human confirms or discards
(individually or in a batch, "Im Chat entschieden – bestätigen"). In `delegation` mode a human
grants a specific agent a mandate per project with expiry (max. 30 days) and a set of actions;
recorded decisions then take effect immediately with the human as the deciding actor and the agent
and token as recorder. All gates (open comments, base check, solo override reason) still apply.

## Consequences

- Audit entries carry `decidedBy` (human), `recordedBy` (agent, token) and the quote.
- The UI marks such decisions "im Chat entschieden"; humans see and can revoke mandates.
- The same pattern is applied to the internal PM tool (reviews and decision requests).
