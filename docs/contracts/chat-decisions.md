# Contract – chat decisions (REQ-1.29, ADR-21)

Conventions from phases 1–6 apply unchanged (problem+json with `code`/`hint`, `{ items,
nextCursor }`, ISO dates, `X-Requested-With: spechub` for cookie writes, permissions only in
core). Migration `0008_chat_decisions`.

## Project setting

`ProjectView.chatDecisions`: `off` | `confirm` (default) | `delegation`. Changed with
`PATCH /api/v1/projects/:key` (project admins). `delegation` requires `approvalMode: "solo"`;
otherwise `VALIDATION_FAILED` with a hint (also when switching to team mode while
`delegation` is set – change both in one request).

## Recording (agents with scope `propose`, permission `chat_decision.record`)

`POST /api/v1/projects/:key/chat-decisions` (bearer) and MCP tool `record_human_decision`:
`{ humanUserId | humanEmail, action, target, payload?, quote }` → 201 `ChatDecisionView`.

| action             | target               | payload                       |
| ------------------ | -------------------- | ----------------------------- |
| `approve_revision` | `{ spec, revision }` | `overrideReason?` (solo mode) |
| `accept_decision`  | `{ decision }`       | `supersedes?`                 |
| `reject_decision`  | `{ decision }`       | `reason?`                     |
| `resolve_thread`   | `{ thread }`         | –                             |
| `answer_question`  | `{ question }`       | `answer` (required)           |

- The human must be a project member allowed to take the action; the target must be decidable
  now (`NOT_FOUND`, `INVALID_TRANSITION`, `FORBIDDEN` with hints). `quote` 1–4000 characters,
  verbatim.
- `off`: `FORBIDDEN`, hint names the direct way in SpecHub.
- `confirm`: stored `pending` (audit `chat_decision.recorded`, actor = agent); a second pending
  one for the same human, action and target is `CONFLICT`.
- `delegation`: needs an active mandate of that human for this agent, project and action, else
  `FORBIDDEN` (`details.mandate`: `none` | `expired` | `revoked`, hint: Vollmachten). The action
  runs at once as the human through the normal service (same gates: `APPROVAL_BLOCKED`, base
  check, override reason from `payload.overrideReason`); status `applied`. If the action fails
  nothing is stored.

`ChatDecisionView = { id, project, human: { userId, displayName }, agent: { id, name }, tokenId,
mode, action, target: { spec, revision, decision, thread, question }, targetLabel, payload,
quote, status: pending|confirmed|discarded|applied, createdAt, decidedAt }`.

## Inbox (humans)

| Method | Path                                           | Result                                                                   |
| ------ | ---------------------------------------------- | ------------------------------------------------------------------------ |
| GET    | `/api/v1/chat-decisions?status=&project=&all=` | own; `all=true`: projects the caller administers (workspace admins: all) |
| POST   | `/api/v1/chat-decisions/:id/confirm`           | `ChatDecisionView` (only the named human)                                |
| POST   | `/api/v1/chat-decisions/:id/discard`           | `ChatDecisionView` (named human or project admin)                        |
| POST   | `/api/v1/chat-decisions/batch-confirm`         | `{ ids }` → `{ items: [{ id, ok, status, error }] }`                     |

Confirming runs the action as the confirming human; gate errors are returned and the decision
stays pending. Audit: the action entry plus `chat_decision.confirmed` / `chat_decision.discarded`.

## Mandates (delegation)

| Method | Path                                 | Body / result                                                                        |
| ------ | ------------------------------------ | ------------------------------------------------------------------------------------ |
| GET    | `/api/v1/mandates?project=&all=`     | own; `all=true` like the inbox                                                       |
| POST   | `/api/v1/projects/:key/mandates`     | `{ agentId, actions[], expiresInDays \| expiresAt }` (≤ 30 days) → 201 `MandateView` |
| DELETE | `/api/v1/projects/:key/mandates/:id` | 204; granting human, project admin or workspace admin                                |

Granting needs `chatDecisions: delegation` (else `CONFLICT`), an active agent with scope
`propose` in the project, and only actions the human may take. Audit `mandate.granted`,
`mandate.revoked` (object type `agent_mandate`).

## Audit and display

Entries written while a chat decision is applied keep the human as actor; `after` additionally
carries `via: "chat"`, `decidedBy`, `recordedBy: { agentId, label, tokenId }`, `quote`,
`chatDecisionId`, `chatMode`, `recordedAt` – part of the hashed document, so the chain verifies.
`ApprovalView.viaChat` and `DecisionView.decidedViaChat` hold the chat origin.
`HUMAN_APPROVAL_REQUIRED` for agents and MCP `UNKNOWN_TOOL` for approve-like names mention
`record_human_decision` when the project accepts chat decisions.

UI: top bar "Im Chat entschieden" with count of pending items (`/chat-decisions`: quote, agent,
target, Bestätigen / Verwerfen / Alle bestätigen); project settings "Entscheidungen aus dem
Chat" (Aus / Bestätigung / Vollmacht, Vollmacht only in Einzelmodus); badge "im Chat
entschieden" with tooltip (agent, quote) on approvals, decisions and audit/history rows.
Page "Vollmachten" (`/mandates`, linked from the inbox and the project settings): grant a mandate
(project in delegation mode, active agent with scope `propose`, only actions the human may take,
1–30 days), list own mandates (active first) and revoke them.
