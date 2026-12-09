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
- Implementation (phase 6): events are derived from the audit entry of the change inside
  `appendAudit` (ADR-9), so every path that audits a change (UI, REST, MCP, imports) emits
  the event in the same transaction without per-service wiring; a rolled-back change leaves
  neither audit entry nor event. Emitted types: `spec.revision.submitted`,
  `spec.revision.approved`, `decision.accepted` (also when superseding), `decision.rejected`,
  `task.status_changed` (incl. claim); `webhook.ping` only for test deliveries. Payloads carry
  keys, ids and actor kind/label/id, never spec content.
- Tables (migration `0007_outbox_webhooks`): `domain_events` (outbox, `dispatched_at`),
  `webhooks` (URL, event types, `secret_encrypted`, `active`, `version`),
  `webhook_deliveries` and `adapter_deliveries` (status, attempt, response code, last error,
  `next_attempt_at`, `retry_until`). A worker in the app process (`OUTBOX_INTERVAL_MS`) fans
  events out and claims due deliveries with `FOR UPDATE SKIP LOCKED` and a 60-second lease,
  so several instances can run it and a crashed attempt is retried.
- Backoff 10 s doubling, capped at 6 h, until 24 h after creation (or after a manual
  redelivery, which keeps the delivery id); request timeout 10 s; no redirects. The event id
  is stable as well (`id` in the body).
- Secrets (`whsec_…`) must be usable for HMAC, so they are stored AES-256-GCM encrypted with
  a key derived from `WEBHOOK_SECRET_KEY` (SHA-256), shown once on create/rotate, never logged
  or audited. Without the key webhooks cannot be created (503 `NOT_CONFIGURED`) and the app
  refuses to start when active webhooks exist.
- SSRF: only http(s); private, loopback, link-local, CGNAT, multicast and reserved targets
  are refused at creation and at connect time on the resolved address (custom DNS lookup);
  `WEBHOOK_ALLOW_PRIVATE=true` lifts this for development and tests.
- Adapters: `AdapterRegistry` / `adapterRegistry` in `core/src/integrations/adapter.ts`; an
  adapter's `onEvent` throwing counts as a failed attempt. A newly registered adapter also
  receives events still in the outbox. No concrete adapters exist.
