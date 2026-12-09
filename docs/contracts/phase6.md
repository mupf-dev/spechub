# Phase 6 contract – outbox, signed webhooks, adapter interface, hardening

Conventions from phases 1–5 apply unchanged (problem+json with `code`/`hint`, ETag/If-Match,
`{ items, nextCursor }`, ISO dates, `X-Requested-With: spechub` for cookie writes, one audit
entry per write, permissions only in core). ADR-12 is binding and was updated with the
implementation facts; operator-facing details are in `docs/operations.md` ("Webhooks",
"Security hardening", "Integration adapters").

## Domain events (REQ-1.24, ADR-12)

- `appendAudit` writes the outbox row for actions that are domain events, in the caller's
  transaction: `spec.revision_submitted` → `spec.revision.submitted`,
  `spec.revision_approved` → `spec.revision.approved`, `decision.accepted` and
  `decision.superseded` → `decision.accepted`, `decision.rejected` → `decision.rejected`,
  `task.status_changed` and `task.claimed` (only if the status changed) →
  `task.status_changed`.
- Event document (body of webhook POSTs, argument of `IntegrationAdapter.onEvent`):
  `{ id, type, createdAt, project: { id, key }, actor: { kind, label, id? }, data }`; `data`
  per type is listed in operations.md. No spec content.

## Webhooks (project admins, `project.admin`)

| Method | Path                                                                  | Body / result                                                               |
| ------ | --------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| GET    | `/api/v1/projects/:key/webhooks`                                      | `{ items: WebhookView[] }`                                                  |
| POST   | `/api/v1/projects/:key/webhooks`                                      | `{ url, events[], description?, active? }` → 201 `WebhookView & { secret }` |
| GET    | `/api/v1/projects/:key/webhooks/:id`                                  | `WebhookView`, ETag                                                         |
| PATCH  | `/api/v1/projects/:key/webhooks/:id` (If-Match)                       | `{ url?, events?, description?, active? }` → `WebhookView`                  |
| DELETE | `/api/v1/projects/:key/webhooks/:id` (If-Match)                       | 204 (delivery log deleted with it)                                          |
| POST   | `/api/v1/projects/:key/webhooks/:id/rotate-secret` (If-Match opt.)    | `WebhookView & { secret }`                                                  |
| POST   | `/api/v1/projects/:key/webhooks/:id/ping`                             | `WebhookDeliveryView` (sent synchronously, no retries)                      |
| GET    | `/api/v1/projects/:key/webhooks/:id/deliveries?limit=`                | `{ items: WebhookDeliveryView[] }`, newest first (max 200)                  |
| POST   | `/api/v1/projects/:key/webhooks/:id/deliveries/:deliveryId/redeliver` | `WebhookDeliveryView` (same delivery id, sent now, 24 h retry window)       |

`WebhookView = { id, project, url, description, events, active, version, createdBy, createdAt,
updatedAt }`; `WebhookDeliveryView = { id, webhookId, eventId, eventType, status:
pending|succeeded|failed, attempt, responseCode, lastError, durationMs, createdAt,
lastAttemptAt, nextAttemptAt, deliveredAt }`. Errors: `VALIDATION_FAILED` (URL scheme,
credentials, private target, unknown/empty events), `NOT_CONFIGURED` (503, no
`WEBHOOK_SECRET_KEY`), `CONFLICT` (redeliver on a disabled webhook). Audit actions
`webhook.created`, `webhook.updated`, `webhook.secret_rotated`, `webhook.deleted` (object type
`webhook`, object id `KEY/<uuid>`), never containing the secret. Agents cannot manage webhooks.

UI: project tab "Webhooks" (`?tab=webhooks`, shortcut `g w`): list, create with event
checkboxes, secret shown once (dialog not dismissable with Escape), enable/disable, rotate,
delete, delivery table with redeliver and "Test senden".

## Adapter interface

`packages/core/src/integrations/adapter.ts`: `IntegrationAdapter { id; onEvent(event);
syncExternalRefs?(request) }`, `AdapterRegistry`, shared `adapterRegistry` used by the server's
outbox worker. Delivery state per adapter and event in `adapter_deliveries`.

## Hardening (REQ-1.25)

- `@fastify/helmet` with an SPA-compatible CSP (see operations.md), HSTS only for https.
- `@fastify/rate-limit`: `/auth/*` per IP (`RATE_LIMIT_AUTH_MAX`), bearer-token writes per token
  prefix (`RATE_LIMIT_WRITE_MAX`), window `RATE_LIMIT_WINDOW_SECONDS`; 429 problem
  `RATE_LIMITED` with hint and `Retry-After`. Test helpers disable both limits unless a test
  sets them.
- New error codes: `RATE_LIMITED` (429), `NOT_CONFIGURED` (503).
- MCP: unknown tools → tool error `UNKNOWN_TOOL` (hint: tool list, or "approvals are human-only"
  for approve/accept-like names); SDK schema validation errors → `VALIDATION_FAILED` with a hint;
  optional `MCP_ALLOWED_HOSTS` → 403 `HOST_NOT_ALLOWED` for other `Host` headers.
