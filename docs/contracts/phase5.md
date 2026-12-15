# Phase 5 contract – agents, tokens, REST completeness, MCP server, context bundle

Conventions from phases 1–4 apply unchanged. ADR-6 (tokens), ADR-8 (matrix), ADR-11 (MCP),
ADR-16 (errors) are binding; ADR-11 is updated in this phase with the verified SDK choice.

## Agents and tokens (REQ-1.17)

- `agents` table (workspace level): `{ id, name, description, createdBy, createdAt, disabledAt }`.
  Managed by workspace admins or project admins (an agent created by a project admin gets a
  scope only in that project).
- `agent_project_scopes(agent_id, project_id, scope 'read'|'propose')` – one scope per project.
  Set/remove by project admins. `membershipOf` for agents resolves through this table
  (`setAgentScopeResolver` hook in context.ts is the integration point).
- `agent_tokens(id, agent_id, prefix, secret_hash, name, created_by, created_at, expires_at,
last_used_at, revoked_at)`. Token string `sh_<prefix>_<secret>`: prefix 8 base32 chars (lookup),
  secret 32 random bytes base64url; only SHA-256(secret) stored; constant-time compare; expiry
  mandatory, max 365 days; revocation immediate; `last_used_at` updated at most once per minute.
  The plaintext token is returned exactly once on creation.
- `resolveAgentToken(db, token)` → `AgentActor | null` (null for unknown, revoked, expired,
  disabled agent). REST: `Authorization: Bearer sh_…` takes precedence over cookies; bearer
  requests are exempt from the CSRF header; invalid bearer → 401 problem
  `UNAUTHENTICATED` with hint "Token unknown, expired or revoked – ask a project admin for a new token".
- Audit: every write by an agent carries agent id and token id (already supported by
  appendAudit). New actions: `agent.created`, `agent.updated`, `agent.disabled`,
  `agent.scope_set`, `agent.token_created`, `agent.token_revoked`.

## Context bundle (REQ-1.21)

`getContextBundle(ctx, projectKey, target: { task: string } | { spec: string; revision?: number })`
→ `{ markdown: string, meta: { spec, revision, approvedAt, stale, generatedAt } }`.
Markdown layout (headings fixed, English, deterministic order):

```
# Context bundle – <TASK-n | SPEC-n>
> Spec SPEC-n · revision r (approved YYYY-MM-DD) · project KEY · generated <iso>
> ⚠ STALE: … (only if the task is stale; lists changed keys and says to rebase / ask a human)
> ⚠ NOT APPROVED (only for explicit draft revisions)
## Working agreement (REQ-1.32: short form of the project agreement or workspace default; `_None._` without)
## Task            (task target only: key, title, status, assignee, description, notes, dependencies with status, evidence)
## Requirements    (linked requirements verbatim with priority; for spec target all)
## Acceptance criteria (linked criteria verbatim, grouped by requirement)
## Context and problem / ## Non-goals / ## Constraints   (sections of the approved revision)
## Decisions       (accepted decisions linked to these requirements, then accepted project-wide decisions: key, title, decision text, consequences)
## Answered questions (answered questions on the spec/task related to these requirements)
## References      (external refs)
```

Requirement and criterion texts come from the latest approved revision (ADR-15); for a stale
task the header warning lists the changes. REST `GET /api/v1/projects/:key/tasks/:task/context`
and `GET /api/v1/projects/:key/specs/:spec/context?revision=` return `text/markdown`
(or JSON with `?format=json`). UI: button "Kontext für Agenten kopieren" on task and spec pages.

## REST completeness (REQ-1.19)

Every UI feature must be reachable via `/api/v1` with bearer auth subject to the scope rules.
New routes: agents CRUD `/api/v1/agents`, `/api/v1/agents/:id`, scopes
`PUT/DELETE /api/v1/projects/:key/agents/:id/scope`, tokens `GET/POST /api/v1/agents/:id/tokens`,
`POST /api/v1/agents/:id/tokens/:tokenId/revoke`, `GET /api/v1/me` (human or agent identity incl.
scopes). OpenAPI: add bearer security scheme, response schemas for all routes (fills the
phase-1 gap), served at `/api/v1/openapi.json`; a test asserts every route has request and
response schemas.

## MCP server (REQ-1.20, ADR-11)

- Separate entry point `packages/mcp/src/main.ts` (port MCP_PORT), path `/mcp`, Streamable
  HTTP, stateless, official TypeScript SDK (verify current package line + API in its docs and
  record in ADR-11). Auth: `Authorization: Bearer sh_…` resolved with `resolveAgentToken`;
  missing/invalid → HTTP 401 with `WWW-Authenticate: Bearer`. Human sessions are not accepted.
  `/health`, `/ready` stay.
- Tools (names fixed; input schemas from core zod; every description says when to use it and
  what it does NOT do; errors are tool errors with `code`, message and `hint`):
  `list_projects`, `search`, `get_spec` (default latest approved; `revision` or
  `include_drafts: true` returns drafts clearly marked NOT APPROVED), `list_decisions`,
  `get_decision`, `get_context_bundle` (task or spec), `list_tasks` (default: tasks assigned to
  me or unassigned, not done), `claim_task`, `update_task` (status/notes only), `add_task_evidence`,
  `propose_decision` (origin task optional), `propose_spec_change` (creates a draft revision based
  on latest approved with the given content or section/requirement edits; never modifies an
  approved revision), `ask_question` (spec or task, optional anchor, blocking flag),
  `list_open_questions`. Additionally `request_review` (submit own draft for review) so agents
  can follow the hint. There are deliberately no approve/accept tools; attempts via REST give
  `HUMAN_APPROVAL_REQUIRED` with the hint.
- Integration tests use the SDK client over real HTTP against a real DB.
- Implementation notes (phase 5): `propose_spec_change` takes `content` (full content) or
  `edits` (ordered list of `set_section`, `add_requirement`, `update_requirement`,
  `remove_requirement`, `add_criterion`, `update_criterion`, `remove_criterion`; schema
  `specEditsSchema` in core, also accepted by REST `POST …/specs/:spec/revisions` as `edits`);
  without `spec` it creates a new spec from `title` + `content`. `update_task` and
  `request_review` accept an optional `expectedVersion` (omitted: current version). Tool
  results are JSON text (`get_context_bundle`: Markdown); errors are `isError` results with
  `{ error: { code, message, hint, details? } }`.

## Acceptance flow test (REQ-1.27, steps 1–9)

`packages/server/test/acceptance.test.ts` (or `test/e2e/`) runs brief steps 1–8 against the
real app + MCP server (in-process listeners) with real Postgres: humans via REST, agent via
MCP client with a `propose` token, approve/accept attempts by the agent via MCP and REST
rejected with the right hint, human accepts the decision → appears in the bundle, new revision
changes a requirement → task stale, diff shows it, `get_spec` returns the new revision, audit
shows every step with correct actor kind, and step 9 (export spec + decision, import into an
empty project, identical re-export) runs in the same file.

## UI notes

Added by the web agent (phase 5); readings the UI relies on where the contract leaves the shape
open. The UI tolerates the alternatives named here; the server side should confirm one.

1. **`mcpUrl` in `GET /auth/config`** (new, optional): absolute URL of the MCP endpoint, e.g.
   derived from `PUBLIC_URL` plus MCP host/port and `/mcp`. The "Für Agenten verbinden" panel
   on `/agents` shows it with an example
   `claude mcp add --transport http spechub <mcpUrl> --header "Authorization: Bearer <TOKEN>"`
   and the REST base `<origin>/api/v1`. When absent or empty, the panel shows `/mcp` with a note
   that the MCP server listens on its own host/port (`MCP_PORT`) and uses `<origin>/mcp` in the
   example command.
2. **Agent list/detail shape**: `GET /api/v1/agents` (`{ items, nextCursor }` or bare array)
   and `GET /api/v1/agents/:id` are read as `{ id, name, description, createdBy?, createdAt?,
disabledAt, scopes: [{ project, scope }] }`. Accepted alternatives: `projects` instead of
   `scopes`, `projectKey`/`key` instead of `project`, `disabled: true` instead of
   `disabledAt`. Recommended: `scopes` with `project`. The project tab "Agenten" and the task
   assignee picker filter this list client-side (no per-project agent route), so
   `GET /api/v1/agents` must be readable by project admins (at least all agents they can
   assign); for others a 403 is shown as a hint, the assignee picker silently omits agents.
3. **Create/update/disable**: `POST /api/v1/agents` `{ name, description }`; a project admin
   (not workspace admin) additionally sends `{ project, scope }` for the first scope (the UI
   requires a project for them; workspace admins may leave it empty). `PATCH
/api/v1/agents/:id` `{ name?, description? }`. Disable = `DELETE /api/v1/agents/:id`
   (soft: sets `disabledAt`, audit `agent.disabled`). No If-Match (agents carry no version).
4. **Scopes**: `PUT /api/v1/projects/:key/agents/:id/scope` with `{ scope: 'read'|'propose' }`,
   `DELETE` removes it; any 2xx body is ignored (the UI refetches the agent list).
5. **Tokens**: `GET /api/v1/agents/:id/tokens` items
   `{ id, prefix, name, createdBy?, createdAt, expiresAt, lastUsedAt, revokedAt }` (no hash).
   `POST` sends `{ name, expiresAt }` (ISO; the UI asks for 1–365 days, default 90, and
   computes `expiresAt` client-side; the server validates max 365 days). The plaintext is read
   from `token` (string), else `plaintext`/`secret`, else `token.plaintext`; the UI shows it once
   in a dialog that cannot be dismissed with Escape. Revoke: `POST .../tokens/:tokenId/revoke`,
   body ignored.
6. **Context bundle**: the UI requests `GET .../tasks/:task/context` and
   `GET .../specs/:spec/context[?revision=n]` with
   `Accept: text/markdown, application/json;q=0.5` and accepts the Markdown text or
   `{ markdown }`. On the spec page `revision` is only sent when the page shows an explicit
   `?revision=`.
7. **Agent identity**: actors are shown with an "Agent" badge plus name wherever `authorKind`,
   `askedByKind`, `origin.kind`, `assignee.kind` or `actor.kind` is `agent`; audit and history
   rows additionally show `actor.tokenId`. The assignee picker offers active agents with scope
   `propose` in the project and sends `{ assignee: { kind: 'agent', agentId } }`.
