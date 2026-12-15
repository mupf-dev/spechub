# Phase 2 contract – decisions, links, traceability, search, external references

Binding interface between `packages/core`, `packages/server` and `packages/web` for phase 2.
Conventions from phase 1 apply unchanged (problem+json, ETag/If-Match, `{ items, nextCursor }`,
ISO date strings, `X-Requested-With: spechub`, one audit entry per write).

## Domain rules

- ADR number per project from `project_counters` kind `adr`; key `ADR-<n>`, never reused.
- Status: `proposed` → `accepted` | `rejected`; `accepted` → `superseded` only via
  `supersedeDecision` (new decision B accepted and declared as superseding A: A becomes
  superseded with `supersededBy = B`, B gets `supersedes = A`, same transaction).
- Only `proposed` decisions are editable. Accept/reject: human maintainer+ only
  (`HUMAN_APPROVAL_REQUIRED` for agents, hint: "A human maintainer must accept it; leave a
  comment or question instead"). Proposing: contributor+ or `propose` agent.
- Origin: `{ kind: 'human'|'agent'|'system', actor: displayName, task: string|null }` – set by the
  service from the actor; `task` accepted as input (task keys arrive in phase 4, store as text).
- Scope `project` (applies to all specs) or `spec` (requires ≥1 linked spec).
- Links: decision ↔ spec (`SPEC-n`) and decision ↔ requirement (`REQ-n.m`). A requirement link
  is valid if the REQ ID exists in any revision of that spec. Links are part of the decision
  (editable while proposed; for accepted decisions links can be added/removed by maintainers,
  audited, because traceability may be completed later).
- Decider + decision date are set on accept/reject from the human actor.
- Full-text search over specs (title + all sections + requirement and criterion text of the
  latest revision and latest approved revision), decisions and (phase 4) tasks: generated
  `tsvector` columns with `simple` config + GIN, `websearch_to_tsquery` with prefix match on the
  last term, ranked by `ts_rank_cd` (since 2026-12-15), results `{ type: 'spec'|'decision'|'requirement', key, title,
snippet, revision? }` (requirements returned as own hits pointing to their spec).
- External references (ADR-12): `{ id, system, type, url, externalId, createdAt }` attached to a
  spec (tasks in phase 4); contributor+ or propose agent may add; maintainer+ or the creator may
  remove; URL must be http(s).

## Core exports (additions)

```ts
// services/decisions.ts
listDecisions(ctx, projectKey, filter?: { status?: DecisionStatus[]; spec?: string; requirement?: string; scope?: 'project'|'spec' }): Promise<DecisionSummary[]>
getDecision(ctx, projectKey, adrKey): Promise<DecisionView>
proposeDecision(ctx, projectKey, input: DecisionInput): Promise<DecisionView>
updateDecision(ctx, projectKey, adrKey, input: DecisionInput, expectedVersion): Promise<DecisionView>   // proposed only
acceptDecision(ctx, projectKey, adrKey, expectedVersion, opts?: { supersedes?: string }): Promise<DecisionView>
rejectDecision(ctx, projectKey, adrKey, expectedVersion, reason?: string): Promise<DecisionView>
setDecisionLinks(ctx, projectKey, adrKey, links: { specs: string[]; requirements: string[] }, expectedVersion): Promise<DecisionView>
exportDecision(ctx, projectKey, adrKey): Promise<{ filename: string; markdown: string }>   // renderDecision, ADR-1
importDecision(ctx, projectKey, markdown): Promise<DecisionView>  // human maintainer+, keeps number/status/decider/date/origin/supersede refs
// DecisionInput = { title, scope, context, options: {name, description, pros: string[], cons: string[]}[], decision, consequences, specs: string[], requirements: string[], originTask?: string|null }
// DecisionView = DecisionInput & { key, number, status, decider: string|null, decidedAt: string|null, date: string, origin, supersedes: string|null, supersededBy: string|null, version, createdAt, rejectionReason: string|null }
// DecisionSummary = { key, number, title, status, scope, date, specs, requirements, origin }

// services/trace.ts
getRequirementTrace(ctx, projectKey, reqKey): Promise<{ key, spec, priority, text, revision, criteria: {key,text}[], decisions: DecisionSummary[] }>  // tasks/evidence added in phase 4
getSpecTrace(ctx, projectKey, specKey): Promise<{ spec: string, decisions: DecisionSummary[], requirements: { key, decisions: string[] }[] }>

// services/search.ts
search(ctx, projectKey | null, query: string, opts?: { types?: ('spec'|'decision'|'requirement')[]; limit?: number }): Promise<SearchHit[]>  // null = all visible projects

// services/external-refs.ts
listExternalRefs(ctx, projectKey, target: { spec: string }): Promise<ExternalRefView[]>
addExternalRef(ctx, projectKey, target, input: { system, type, url, externalId? }): Promise<ExternalRefView>
removeExternalRef(ctx, projectKey, refId): Promise<void>
```

Audit actions: `decision.proposed`, `decision.updated`, `decision.accepted`, `decision.rejected`,
`decision.superseded`, `decision.links_set`, `decision.imported`, `external_ref.added`,
`external_ref.removed`.

## REST (additions)

| Method   | Path                                                                   | Service                                 |
| -------- | ---------------------------------------------------------------------- | --------------------------------------- |
| GET/POST | /api/v1/projects/:key/decisions (`?status=&spec=&requirement=&scope=`) | listDecisions / proposeDecision         |
| POST     | /api/v1/projects/:key/decisions/import (text/markdown)                 | importDecision                          |
| GET/PUT  | /api/v1/projects/:key/decisions/:adr                                   | getDecision / updateDecision (If-Match) |
| POST     | /api/v1/projects/:key/decisions/:adr/accept `{ supersedes? }`          | acceptDecision (If-Match)               |
| POST     | /api/v1/projects/:key/decisions/:adr/reject `{ reason? }`              | rejectDecision (If-Match)               |
| PUT      | /api/v1/projects/:key/decisions/:adr/links `{ specs, requirements }`   | setDecisionLinks (If-Match)             |
| GET      | /api/v1/projects/:key/decisions/:adr/export                            | exportDecision                          |
| GET      | /api/v1/projects/:key/requirements/:req/trace                          | getRequirementTrace                     |
| GET      | /api/v1/projects/:key/specs/:spec/trace                                | getSpecTrace                            |
| GET      | /api/v1/search?q=&project=&types=                                      | search                                  |
| GET/POST | /api/v1/projects/:key/specs/:spec/external-refs                        | list / add                              |
| DELETE   | /api/v1/projects/:key/external-refs/:id                                | remove                                  |

## UI (additions)

Decisions tab in the project (list with status filter, propose form with option editor,
detail with accept/reject/supersede for maintainers, links editor, export, import upload);
on the spec page: decisions per requirement and spec-level decisions (bidirectional
navigation REQ ↔ ADR); requirement trace panel; global search (`/` shortcut) with results
grouped by type; external references list on spec page.

## UI notes

Added by the web agent (phase 2); clarifications the UI relies on, to be confirmed by the
server side. The UI is written to tolerate both readings where noted.

1. **Search response**: the UI accepts `{ items: SearchHit[], nextCursor }` (REST list
   convention) and a bare array. Each hit should additionally carry `project` (project key) so
   hits of a cross-project search (`project` omitted) can be opened; without it the UI only
   resolves hits when the search was limited to the current project. Requirement hits may carry
   `spec`; otherwise the UI derives `SPEC-n` from `REQ-n.m`.
2. **Search snippet**: rendered as plain text; matches may be marked with `<b>…</b>` (the
   `ts_headline` default) or `<mark>…</mark>`; any other markup is shown literally.
3. **Decision list filter**: the UI sends at most one `status` value (`?status=accepted`), so
   the multi-value encoding of `status` does not matter to the UI. `types` for search is not
   used by the UI.
4. **ETag/If-Match** on decisions uses `DecisionView.version` (as for other objects); a 412
   shows a reload prompt.
5. **External reference removal**: `ExternalRefView` has no creator, so the UI shows the remove
   button to contributor+ and relies on the server (`FORBIDDEN` with hint) for the
   "maintainer+ or creator" rule. An optional `createdBy` would let the UI hide it.
6. **List endpoints** `GET .../decisions` and `GET .../specs/:spec/external-refs` are assumed to
   return `{ items, nextCursor }`; trace endpoints return the plain objects from the service.
7. **Traceability UX additions** (docs/ux/traceability-ux.md, B1/B2/B5, additive):
   `DecisionSummary.excerpt` (plain text, first paragraph or first list item of `decision`,
   ≤ 280 characters, `…` when cut; empty without text).
   `GET /api/v1/projects/:key/decisions/:adr/trace` → `DecisionTrace = { decision, specs:
[{ key, title, latestApprovedRevision }], requirements: [{ key, spec, priority, text,
revision, state }], tasks: TraceTask[] }` (`project.read`; specs = linked specs plus the
   specs of linked requirements). Search: a query that is exactly one key
   (`SPEC|REQ|AC|ADR|TASK|PLAN-…`, case-insensitive) returns that object first, then the
   full-text hits; hit types `criterion` and `plan` exist only for such exact matches and are
   valid values of `types`.
