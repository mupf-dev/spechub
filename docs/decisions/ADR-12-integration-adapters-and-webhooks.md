---
id: ADR-12
title: Integration adapter interface, external references and signed webhooks
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.24]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-12: Integration adapter interface, external references and signed webhooks

## Context

Azure DevOps, GitHub and Jira come later and must not require restructuring.

## Decision

- **Domain events** are written to an outbox table in the same transaction as the change
  (`spec.revision.approved`, `decision.accepted`, `task.status_changed`, …).
- **Webhooks** consume the outbox: per project subscriptions (URL, event types, secret),
  POST with JSON body, headers `X-SpecHub-Event`, `X-SpecHub-Delivery`,
  `X-SpecHub-Signature: sha256=<HMAC(secret, timestamp + "." + body)>` and
  `X-SpecHub-Timestamp`; exponential retry up to 24 h; delivery log visible to admins.
- **External references** (`system`, `type`, `url`, `external_id`) are a generic table
  attached to specs and tasks.
- **Adapter interface** (`core/src/integrations/adapter.ts`): `IntegrationAdapter` with
  `id`, `onEvent(event)`, optional `syncExternalRefs(...)`; adapters are registered at
  startup and receive events from the same outbox. No adapters are implemented now.

## Consequences

- Webhooks and adapters share delivery guarantees (at least once; consumers deduplicate by
  delivery id).
