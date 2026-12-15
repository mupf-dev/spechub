# Phase 7 contract – compliance catalogs, subscriptions, applicability, OSCAL

Conventions from phases 1–6 apply unchanged (problem+json with `code`/`hint`, ETag/If-Match,
`{ items, nextCursor }`, ISO dates, `X-Requested-With: spechub` for cookie writes, exactly one
audit entry per write, permissions only in core, domain events via the outbox). SPEC-2
(revision 1, REQ-2.1 … REQ-2.17) and ADR-17, ADR-18, ADR-19 are binding; ADR-22, ADR-23 and
ADR-24 are Proposed and must be accepted before the parts that depend on them are merged.
ADR-20 (solo mode) and ADR-21 (chat decisions, migration 0008) are applied at workspace level
for catalogs.

## Domain rules

- **Workspace roles** (ADR-17): table `workspace_roles(user_id, role 'compliance_manager')`,
  granted and revoked by workspace admins (`workspace.role_granted`, `workspace.role_revoked`).
  A workspace admin is not automatically a compliance manager. Agents never hold the role.
- **Catalog** (workspace level) `{ key, title, description, kind: 'external'|'internal',
source: { publisher, url, edition, publishedAt, licence, attribution, textRestricted },
updateSource, version }`. `key` is 2–12 chars `[A-Z][A-Z0-9]*`, unique per workspace,
  immutable. `textRestricted: true` (ISO skeletons, ADR-19) forbids control text in templates
  and exports of templates. Create/edit: compliance manager; agents only through
  `proposeCatalogChange`.
- **Catalog revision**: `number`, status `draft|in_review|approved|superseded|rejected` with the
  spec lifecycle (ADR-7), `basedOn`, author (human or agent), `oscalExtra` (opaque catalog-level
  JSON, ADR-24). Content: groups `{ id, parentId, class, title, order, extra }` and controls
  `{ id, groupId, parentControlId, label, class, title, statement, guidance, props, links,
withdrawn, altId, order, extra }`. Control and group IDs are unique per revision
  (AC-2.1.1: `CONFLICT` naming the ID). Drafts are edited with `catalogEditsSchema`:
  `set_metadata`, `add_group`, `update_group`, `remove_group`, `add_control`,
  `update_control`, `remove_control`, `move_control`. Submitted revisions are frozen.
- **Catalog diff** between two revisions: groups and controls `added|removed|changed` with
  before/after of `title`, `statement`, `guidance`, `withdrawn`, `label`; controls match by ID,
  then by `altId` (reported as `renamed`).
- **Catalog approval** (REQ-2.2, REQ-2.14, ADR-20): workspace settings
  `catalogApprovalMode: 'team'|'solo'` (default `team`), `catalogRequiredApprovals` (default 1)
  and `catalogChatDecisions: 'off'|'confirm'|'delegation'` (default `confirm`; `delegation`
  only with `solo`), changed by workspace admins (`workspace.settings_updated`). Only
  compliance managers approve. Team: the author may not approve (`FORBIDDEN`, hint "ask
  another compliance manager"). Solo: effective required approvals 1, author may approve; open
  comment threads on the revision need `override: { reason }` (same validation, storage and
  `APPROVAL_BLOCKED` details as phase 3 "Solo mode", plus `catalog: KEY`). Agents:
  `HUMAN_APPROVAL_REQUIRED` with the hint to call `request_review`. Approving supersedes the
  previous approved revision; subscriptions stay pinned (AC-2.3.1).
- **Catalog comments**: comment threads (phase 3 service) get the target
  `catalog_revision` with anchors `{ kind: 'catalog' }`, `{ kind: 'group', key }`,
  `{ kind: 'control', key }`; same resolve rules, compliance managers act as maintainers.
- **Chat decisions for catalogs** (REQ-2.15, ADR-21): `chat_decisions` and `agent_mandates`
  (migration 0008) get `project_id` nullable plus `target_kind` `catalog_revision`; a
  workspace-level mandate (project null) is granted by a compliance manager, max 30 days,
  actions `catalog.approve`. Confirm mode creates a pending chat decision for the named
  compliance manager; delegation applies the approval with `decidedBy` human, `recordedBy`
  agent + token, quote. Deviation approvals use the project's `chatDecisions` setting and
  the action `deviation.approve`.
- **Agent catalog scopes** (REQ-2.16): `agent_catalog_scopes(agent_id, catalog_id null = all,
scope 'read'|'propose')`, set by compliance managers (`agent.catalog_scope_set`). `read`:
  list/get catalogs and revisions; `propose`: additionally `proposeCatalogChange` and
  `request_review` on own catalog drafts. Subscribed controls of a project are readable with
  the project scope alone.
- **Subscription** (REQ-2.3) `SUB-<catalogKey>` per project and catalog (one per catalog):
  `{ catalog, revision (approved only), selection: { all: true } | { groups: string[],
controls: string[] }, version }`. Subscribe/change/upgrade/unsubscribe: maintainer+.
  Unsubscribing keeps applicability rows (archived) for audit and the SoA history.
- **Applicability** (REQ-2.4, REQ-2.12, REQ-2.13) one row per project and subscribed control:
  `status: 'applicable'|'not_applicable'|'deviation'`, `scope: 'requirements'|'project'`
  (only for `applicable`), `requirements: REQ-…[]` (must exist in an approved revision of a
  spec of the project; `requirements` scope needs ≥1), `justification` (mandatory for
  `not_applicable` and `deviation`, AC-2.4.1), `decision: ADR-…|null`, deviation fields
  `owner (human member), deadline (date, today < d ≤ today + 365), followUpTask, state:
'proposed'|'approved'|'overdue'|'closed', approvedBy, approvedAt, remindedAt`, `stale`,
  `staleChanges`, `version`. Write: maintainer+ (humans); deviation approval per project setting
  `deviationApproval` = `maintainer` (default) | `compliance_manager` | `both` (four-eyes), human only;
  in solo mode also the owner for their own deviation; agents → `HUMAN_APPROVAL_REQUIRED`.
  Controls without a row are `unmapped`.
- **Applicability proposals** (`propose_mapping`): contributor+ or `propose` agents create
  `{ id, control, proposed: ApplicabilityInput, note, proposedBy, state:
'open'|'accepted'|'rejected' }`; accept (maintainer+ human, applies the input as one write,
  audit `applicability.proposal_accepted` with the proposal) or reject with reason. Open
  proposals do not change coverage (AC-2.16.2).
- **Staleness** (REQ-2.6, ADR-15): `upgradeSubscription` in one transaction computes the
  catalog diff for the selected controls; rows of changed or removed controls get `stale =
true` and `staleChanges = [{ control, change, before, after }]`; new controls appear
  unmapped. Approving a spec revision that removes or changes a mapped requirement marks the
  applicability rows mapped to it stale (same transaction as the approval, like tasks).
  `confirmApplicability` (maintainer+) clears stale.
- **Deviation job** (ADR-23): runs daily in the server process (next to the outbox worker,
  advisory lock so only one instance runs). Reminder: once per deviation when
  `deadline - reminderDays` (project setting `deviationReminderDays`, default 14) is reached →
  event `compliance.deviation_due`. Overdue: the day after the deadline → state `overdue`,
  event `compliance.deviation_overdue`. Both audited with the `system` actor.
- **Coverage** (REQ-2.5) per project and control: `unmapped`, `not_applicable`,
  `project_wide` (applicable, project scope, no requirement), `mapped_uncovered` (no task
  links any mapped requirement), `covered` (≥1 non-done task), `done`, `evidenced` (as in
  phase 4), `deviation`, `deviation_overdue`, `proposed_deviation`; plus `stale` flag. Gaps =
  `unmapped + mapped_uncovered + deviation_overdue + stale`.
- **Context bundle** (REQ-2.10, REQ-2.12, ADR-22): new section `## Controls` after
  `## Decisions`: mapped controls of the target's requirements (catalog key, revision, ID,
  label, title, statement, guidance omitted, mapping), then project-wide controls in short
  form, each control once, sorted by catalog key and control order; deviations show
  `DEVIATION until YYYY-MM-DD` (or `OVERDUE`). Parameter insertions are rendered with the
  parameter label or values (ADR-24). `meta.controls` lists the control keys.
- **Requirement trace**: `getRequirementTrace` gains `controls: [{ catalog, revision, id,
label, title, status, scope }]`; the control page shows mapped requirements (AC-2.4.2).
- **Update sources** (REQ-2.8): `{ kind: 'url', url (https), format: 'oscal-json', interval:
'daily'|'weekly' }` per catalog (compliance manager). The check fetches with the webhook SSRF
  guard, max 64 MiB, compares SHA-256 with the last seen document; on change it imports into
  a new draft revision based on the latest approved revision, stores the diff and emits
  `catalog.update_available`; at most one open update draft per catalog (AC-2.8.1).
- **Templates** (REQ-2.9, ADR-19): `templates/catalogs/<KEY>/catalog.json` (OSCAL) plus
  `NOTICE.md` (source, edition, licence, attribution). `installCatalogTemplate` creates the
  catalog with a draft revision 1. Templates with `textRestricted` contain no control text;
  `exportCatalog` of such a catalog with `asTemplate: true` refuses customer text.
- **Search**: controls of approved catalog revisions are indexed (`type: 'control'`, title +
  statement + label), visible to all workspace members.
- **Audit** object types and ids: `catalog` `CATALOG/<KEY>`, `catalog_revision`
  `CATALOG/<KEY>/r<n>`, `subscription` `<PROJECT>/SUB-<KEY>`, `applicability`
  `<PROJECT>/<KEY>/<controlId>`. Workspace-level entries have no project. Actions:
  `catalog.created`, `catalog.updated`, `catalog.imported`, `catalog.revision_created`,
  `catalog.revision_edited`, `catalog.revision_submitted`, `catalog.revision_approved`,
  `catalog.revision_rejected`, `catalog.update_checked`, `subscription.created`,
  `subscription.updated`, `subscription.upgraded`, `subscription.removed`,
  `applicability.set`, `applicability.confirmed`, `applicability.marked_stale`,
  `applicability.proposed`, `applicability.proposal_accepted`,
  `applicability.proposal_rejected`, `deviation.approved`, `deviation.reminded`,
  `deviation.overdue`, `deviation.closed` (REQ-2.11: before/after, agent + token).
- **Domain events** (outbox, project-scoped): `catalog.revision.approved` (one event per
  subscribed project: "upgrade available"), `catalog.update_available` (to projects
  subscribed to the catalog), `compliance.deviation_due`, `compliance.deviation_overdue`,
  `compliance.applicability_proposed`.

## Core exports (additions)

```ts
// catalogs (services/catalogs.ts)
createCatalog(ctx, input: CatalogInput): Promise<CatalogView>
listCatalogs(ctx, filter?: { kind? }): Promise<CatalogSummary[]>
getCatalog(ctx, catalogKey): Promise<CatalogView>                 // incl. revisions summary
updateCatalog(ctx, catalogKey, input: Partial<CatalogInput>, expectedVersion): Promise<CatalogView>
createCatalogRevision(ctx, catalogKey, input: { basedOn?: number; edits?: CatalogEdit[]; document?: CatalogDocument }): Promise<CatalogRevisionView>
getCatalogRevision(ctx, catalogKey, revision?: number | 'latest'): Promise<CatalogRevisionView>   // default latest approved
editCatalogRevision(ctx, catalogKey, revision, edits: CatalogEdit[], expectedVersion): Promise<CatalogRevisionView>
submitCatalogRevision / withdrawCatalogRevision / rejectCatalogRevision(ctx, catalogKey, revision, …)
approveCatalogRevision(ctx, catalogKey, revision, opts?: { override?: { reason: string } }): Promise<CatalogRevisionView>
diffCatalogRevisions(ctx, catalogKey, from, to): Promise<CatalogDiff>
getControl(ctx, catalogKey, controlId, opts?: { revision?; project? }): Promise<ControlView>
proposeCatalogChange(ctx, catalogKey, input: { basedOn?; edits: CatalogEdit[]; note? }): Promise<CatalogRevisionView>
setWorkspaceRole / getWorkspaceSettings / updateWorkspaceSettings(ctx, …)
setAgentCatalogScope(ctx, agentId, catalogKey | null, scope | null): Promise<void>
// oscal (packages/core/src/oscal/, pure functions, no DB)
parseOscalCatalog(json: unknown): CatalogDocument          // throws VALIDATION_FAILED with path + hint
renderOscalCatalog(doc: CatalogDocument, meta): OscalCatalog
renderOscalComponentDefinition(soa: StatementOfApplicability): OscalComponentDefinition
importCatalog(ctx, input: { catalog?: string; oscal: unknown; source?: Partial<CatalogSource> }): Promise<CatalogRevisionView>
exportCatalog(ctx, catalogKey, revision, format: 'oscal'|'markdown', opts?: { asTemplate? }): Promise<string>
installCatalogTemplate(ctx, templateKey): Promise<CatalogRevisionView>
checkCatalogUpdate(ctx | system, catalogKey): Promise<{ changed: boolean; revision?: number }>
// compliance (services/compliance.ts)
subscribe(ctx, projectKey, input: { catalog; revision; selection? }): Promise<SubscriptionView>
updateSubscription / upgradeSubscription(ctx, projectKey, catalogKey, input, expectedVersion): Promise<SubscriptionView>
unsubscribe(ctx, projectKey, catalogKey, expectedVersion): Promise<void>
listControls(ctx, projectKey, filter?: { catalog?; status?: CoverageStatus[]; requirement?; stale?; scope? }): Promise<ProjectControlSummary[]>
setApplicability(ctx, projectKey, catalogKey, controlId, input: ApplicabilityInput, expectedVersion?): Promise<ApplicabilityView>
confirmApplicability(ctx, projectKey, catalogKey, controlId, expectedVersion): Promise<ApplicabilityView>
approveDeviation(ctx, projectKey, catalogKey, controlId, expectedVersion, opts?: { override? }): Promise<ApplicabilityView>
proposeMapping(ctx, projectKey, catalogKey, controlId, input: ApplicabilityInput & { note? }): Promise<ApplicabilityProposalView>
listMappingProposals / acceptMappingProposal / rejectMappingProposal(ctx, projectKey, …)
getComplianceCoverage(ctx, projectKey, filter?): Promise<ComplianceCoverageView>
exportStatementOfApplicability(ctx, projectKey, format: 'csv'|'json'|'markdown'|'oscal'): Promise<string>
runDeviationCheck(db, now: Date): Promise<{ reminded: number; overdue: number }>
// ApplicabilityInput = { status; scope?; requirements?; justification?; decision?; deviation?: { owner: userId; deadline: 'YYYY-MM-DD'; followUpTask? } }
// CatalogDocument / GroupDoc / ControlDoc: the OSCAL-independent interchange shape of ADR-24
//   ControlDoc = { id, class?, label?, title, statement, guidance, props, links, withdrawn, altId?, controls: ControlDoc[], extra? }
```

## REST (additions)

| Method       | Path                                                                            | Service                                     |
| ------------ | ------------------------------------------------------------------------------- | ------------------------------------------- |
| GET/PATCH    | /api/v1/workspace/settings                                                      | get/updateWorkspaceSettings (admin)         |
| PUT/DELETE   | /api/v1/workspace/roles/:userId/compliance_manager                              | setWorkspaceRole (admin)                    |
| GET/POST     | /api/v1/catalogs                                                                | listCatalogs / createCatalog                |
| GET/PATCH    | /api/v1/catalogs/:catalog                                                       | getCatalog / updateCatalog (If-Match)       |
| POST         | /api/v1/catalogs/import (`{ catalog?, oscal, source? }`)                        | importCatalog                               |
| GET/POST     | /api/v1/catalogs/templates · /api/v1/catalogs/templates/:template/install       | list / installCatalogTemplate               |
| GET/POST     | /api/v1/catalogs/:catalog/revisions                                             | list / createCatalogRevision                |
| GET/PATCH    | /api/v1/catalogs/:catalog/revisions/:n (`edits`)                                | getCatalogRevision / editCatalogRevision    |
| POST         | /api/v1/catalogs/:catalog/revisions/:n/{submit,withdraw,approve,reject}         | lifecycle (`approve` body `{ override? }`)  |
| GET          | /api/v1/catalogs/:catalog/diff?from=&to=                                        | diffCatalogRevisions                        |
| GET          | /api/v1/catalogs/:catalog/revisions/:n/export?format=oscal\|markdown            | exportCatalog                               |
| GET          | /api/v1/catalogs/:catalog/controls/:control?revision=&project=                  | getControl                                  |
| PUT/DELETE   | /api/v1/catalogs/:catalog/update-source · POST …/update-source/check            | update source / checkCatalogUpdate          |
| PUT/DELETE   | /api/v1/agents/:id/catalog-scope (`{ catalog?, scope }`)                        | setAgentCatalogScope                        |
| GET/POST     | /api/v1/projects/:key/subscriptions                                             | list / subscribe                            |
| PATCH/DELETE | /api/v1/projects/:key/subscriptions/:catalog                                    | updateSubscription / unsubscribe (If-Match) |
| POST         | /api/v1/projects/:key/subscriptions/:catalog/upgrade `{ revision }`             | upgradeSubscription (If-Match)              |
| GET          | /api/v1/projects/:key/controls (`?catalog=&status=&requirement=&stale=&scope=`) | listControls                                |
| PUT          | /api/v1/projects/:key/controls/:catalog/:control/applicability                  | setApplicability (If-Match when it exists)  |
| POST         | /api/v1/projects/:key/controls/:catalog/:control/{confirm,approve-deviation}    | confirmApplicability / approveDeviation     |
| GET/POST     | /api/v1/projects/:key/mapping-proposals                                         | list / proposeMapping                       |
| POST         | /api/v1/projects/:key/mapping-proposals/:id/{accept,reject}                     | accept / reject                             |
| POST         | /api/v1/projects/:key/compliance/proposals/{accept,reject} (REQ-2.18)           | acceptProposals / rejectProposals (bulk)    |
| GET          | /api/v1/projects/:key/compliance/coverage                                       | getComplianceCoverage                       |
| GET          | /api/v1/projects/:key/compliance/soa?format=csv\|json\|markdown\|oscal          | exportStatementOfApplicability              |

Control IDs in paths are URL-encoded (`Art.13`, `ac-2.1`, `GC.1.1`). Chat decisions for
catalog revisions and deviations reuse the phase routes of migration 0008 with
`target: { catalog, revision }` or `target: { project, catalog, control }`.

## MCP tools (additions, REQ-2.16)

`list_controls` (`project` → subscribed controls with status, scope, mapped requirements,
deviation; or `catalog` + `revision?` → controls of an approved revision; filters as REST;
does not return proposals), `get_control` (`catalog`, `control`, `revision?`, `project?`),
`propose_catalog_change` (`catalog`, `edits` from `catalogEditsSchema`, `basedOn?`, `note`;
needs catalog scope `propose`; result hints `request_review`), `propose_mapping` (`project`,
`catalog`, `control`, `status`, `scope?`, `requirements?`, `justification?`, `deviation?`,
`note`; creates a proposal, never an applicability row). `request_review` accepts
`{ catalog, revision }`. `get_context_bundle` includes controls (no new parameter). No approve
tools; `unknownToolHint` covers `approve_catalog*`/`approve_deviation*`.

## UI

- Top-level area "Kataloge" (`/catalogs`, shortcut `g k`): list with source, edition, licence
  badge, latest approved revision, open drafts. Catalog page: group/control tree with filters
  (props such as `sec_level`, withdrawn hidden by default), control detail with statement,
  guidance, props, links and "in Projekten zugeordnet"; revision list, diff view (reuses the
  spec diff components), draft editor for controls/groups, review with comments anchored at
  controls, approve with solo override dialog, "Im Chat entschieden – bestätigen" list,
  import dialog (OSCAL JSON upload, preview counts before import), update source settings,
  template gallery with licence notice, export buttons.
- Workspace admin page: compliance managers, catalog approval settings, agent catalog scopes.
- Project tab "Compliance" (`?tab=compliance`, shortcut `g c`): subscriptions (subscribe,
  selection, upgrade with diff preview), control table with status filter, applicability
  editor (status, scope "projektweit", requirement picker over approved revisions,
  justification, ADR link, deviation owner/deadline/follow-up task), stale banner with
  control diff and "bestätigen", proposals inbox (accept/reject), coverage summary with gap
  count, SoA export (CSV, JSON, Markdown, OSCAL), deviation list sorted by deadline with
  overdue highlighted.
- Requirement trace panel and spec coverage show mapped controls; the context bundle preview
  shows the `## Controls` section; search groups hits `type: 'control'` as "Controls".

## Migration outline

- `0011_catalogs`: `workspace_roles`, workspace settings columns (`catalog_approval_mode`,
  `catalog_required_approvals`, `catalog_chat_decisions`), `catalogs`, `catalog_revisions`,
  `catalog_groups`, `catalog_controls` (unique `(revision_id, control_id)`, tsvector + GIN),
  `catalog_revision_approvals` (override jsonb, via_chat jsonb), `agent_catalog_scopes`,
  `catalog_update_sources`; comment threads gain target `catalog_revision`; `agent_mandates`
  and `chat_decisions` get nullable `project_id` and the catalog target kind; counters.
- `0012_compliance`: `catalog_subscriptions`, `control_applicability` (deviation columns,
  stale, version), `applicability_proposals`, project column `deviation_reminder_days`,
  indexes for the deviation job (`deadline`, `state`).
- Both migrations are additive; phase 1–6 data stays valid (ADR-17). The numbers 0009 and
  0010 went to local accounts and API keys (ADR-25), hence 0011 and 0012.

### Notes from the implementation of M1 (agent A)

- Tables: `workspaces` gained the three settings plus `version` (ETag of
  `/api/v1/workspace/settings`). `catalog_groups.group_id` / `catalog_controls.control_id`
  share one ID space per revision (as in OSCAL); siblings are ordered by `position`, nested
  controls carry the group of their parent. `comment_threads`: `project_id`/`revision_id`
  nullable, `catalog_revision_id`, check constraint per target. `chat_decisions` and
  `agent_mandates` gained `workspace_id` (backfilled) and nullable `project_id`; the action
  `catalog.approve` is only allowed without project. `catalog_update_sources` exists for
  agent B (`check_interval`, `last_sha256`, `last_status`).
- Core: `catalog-schemas.ts` (input schemas incl. `catalogEditsSchema`,
  `catalogDocumentSchema` accepting the `CatalogDocument` of `oscal/types.ts`),
  `catalog-model.ts` (pure flatten/nest, `applyCatalogEdits`, `diffCatalogContent`),
  `services/workspace.ts`, `services/catalogs.ts`, `services/catalog-comments.ts`; catalog
  permissions `canCatalog`/`assertCanCatalog` in `permissions.ts`. The lifecycle functions
  take `expectedVersion` like the spec functions:
  `approveCatalogRevision(ctx, key, n, expectedVersion, { override? })`. `importCatalog`
  should call `createCatalogRevision(ctx, key, { document })` (inside `inTransaction`);
  `CatalogDocument.extra` is stored as `oscalExtra`, group/control `extra` per item.
  `getCatalogDocument` returns the nested document of a revision for exports.
- Rules decided in M1: every human of the workspace reads catalogs; compliance managers do
  everything else (create, edit any draft, submit, withdraw, approve, reject, comment, resolve
  any thread, catalog scopes, catalog mandates). `propose` agents create drafts only from
  edits (with `note`), edit/submit/withdraw their own drafts and comment; `read` agents read.
  A new draft is always based on the latest approved revision (`basedOn` otherwise →
  `BASE_OUTDATED`). `remove_group`/`remove_control` refuse non-empty items (`CONFLICT` with a
  hint to move/remove children or set `withdrawn`). Partial approvals are audited as
  `catalog.approval_added`, withdrawals as `catalog.revision_withdrawn`, comments as
  `comment.*` with ids below `CATALOG/<KEY>/r<n>/`.
- Chat decisions for catalogs: `POST /api/v1/chat-decisions` (agents, body
  `{ humanUserId|humanEmail, action: 'catalog.approve', target: { catalog, revision },
payload?: { overrideReason }, quote }`), confirmation/discard through the existing routes
  (discard: the named human or a workspace admin); mandates `POST /api/v1/mandates`
  (compliance managers, `{ agentId, expiresInDays|expiresAt }`) and
  `DELETE /api/v1/mandates/{id}`. Views: `project` is null, `target.catalog` is set.
- Extra routes: `GET /api/v1/workspace/roles`, `GET /api/v1/catalogs/{catalog}/history`,
  comments (`GET/POST …/revisions/{n}/comments`, `PATCH …/comments/{id}`,
  `POST …/comment-threads/{id}/resolve`), `DELETE /api/v1/agents/{id}/catalog-scope?catalog=`.
  `GET …/revisions/{n}` accepts `approved|latest|<n>` and `content=false`; lifecycle
  transitions return the revision without content.
- `GET /me`: humans gain `workspaceRoles`, agents `catalogScopes`; agent views gain
  `catalogScopes`. Search hits: `project` is nullable, control hits carry `catalog` and
  `revision`; controls are only searched without a project filter (subscribed controls in a
  project follow with M2). Domain event `catalog.revision.approved` follows with
  subscriptions in M2.

### Notes from the implementation of M2 (agent A)

- **SoA data for B2** (`services/compliance.ts`):
  `getStatementOfApplicability(ctx, projectKey, opts?: { now?: Date }): Promise<SoaExport>`,
  where `SoaExport extends StatementOfApplicability` (`oscal/soa.ts`) and can be passed to
  `renderOscalComponentDefinition` unchanged. Catalogs carry `{ key, title, revision,
latestApproved, controls }` (no `source`; B2 may set it), controls are `SoaControl` plus
  `{ coverage: CoverageStatus, stale: boolean, tasks: string[] }`; `deviation` additionally has
  `ownerId`, `approvedBy: string[]`, `approvedAt`, `followUpTask`. Controls of every
  subscription in catalog key and document order, `unmapped` for controls without a row.
  `exportStatementOfApplicability(ctx, key, 'oscal')` returns the body of B2's
  `exportSoaOscal`, whose default loader is now `getStatementOfApplicability`; the single route
  `GET /api/v1/projects/{key}/compliance/soa` lives in `routes-compliance.ts` (`format` defaults
  to `csv`; `oscal` delegates to `exportSoaOscal`). AC-2.17.1 is tested through the database
  (core, schema-validated) and over REST.
- **Events to subscribed projects**: `emitProjectEvent(trx, actor, { projectId, projectKey,
type, data })` in `integrations/events.ts` writes an outbox row without an audit entry (the
  workspace-level audit entry is the cause). `catalog.revision.approved` (data `{ catalog,
revision, supersededRevision, subscribedRevision }`) is emitted for every project subscribed
  to the catalog. `catalog.update_available` (B2) should use the same helper and
  `subscribedProjects(trx, catalogId)`. `DOMAIN_EVENT_TYPES` gains all five phase-7 types.
- Tables (migration `0012_compliance`): `catalog_subscriptions` (unique per project and
  catalog, `revision_id`, `selection` jsonb, `version`), `control_applicability` (one active row
  per project, catalog and control: partial unique index `where archived_at is null`; deviation
  columns, `deviation_approvals` jsonb, `stale`/`stale_since`/`stale_changes`),
  `applicability_proposals`, project columns `deviation_approval` and
  `deviation_reminder_days`; the chat decision and mandate checks gain `deviation.approve`.
  `date` columns are read as `YYYY-MM-DD` strings (pg type parser 1082).
- Subscriptions: the subscribed set is the selection without withdrawn controls (groups include
  subgroups, controls include sub-controls). Narrowing the selection archives the decisions of
  deselected controls (`archivedControls` in `subscription.updated`); unsubscribing archives all
  and rejects open proposals; subscribing again starts without decisions.
  `GET /projects/{key}/subscriptions/{catalog}` exists as well (ETag).
- Applicability rules (`checkApplicability`, pure): `scope` is allowed for `applicable`
  (default `requirements`) and `deviation` (so a project-wide control can carry a deviation and
  keeps appearing in bundles); `requirements` for `applicable` and `deviation`, never for
  `not_applicable`. Requirements must be in the latest approved revision of a project spec;
  `decision` must exist; the deviation owner must be a project member; `followUpTask` must exist.
  Errors name every field in `details.issues` (AC-2.13.1). A new decision clears `stale`.
  Leaving `deviation` is audited as `deviation.closed` (state `closed`, the deviation fields stay
  as history). Changing owner, deadline or justification of a deviation resets it to `proposed`
  (new approval, `remindedAt` cleared).
- Deviation approval: maintainer+ / compliance manager (who must be able to read the project,
  i.e. be a member) / `both` = one maintainer and one compliance manager, two people (a person
  with both roles counts for the missing one). Team mode: the owner may not approve their own
  deviation; solo mode: one approval suffices and the owner may approve. Only `proposed`
  deviations are approved (`overdue` → set a new deadline). A partial approval (`both`) is
  audited as `deviation.approval_added`. `approveDeviation` has no `opts.override` (no gate to
  override). Chat decisions: `action: 'deviation.approve'`, `target: { catalog, control }`;
  the human must qualify under `deviationApproval`.
- Deviation job: `runDeviationCheck(db, now)` (`pg_try_advisory_xact_lock(7461004)`; 7461002 is the workspace bootstrap lock) checks
  `proposed` and `approved` deviations: overdue when `deadline < today` (UTC), reminder once
  when `deadline - deviationReminderDays <= today <= deadline`. The server runs it at start and
  every `DEVIATION_CHECK_INTERVAL_MS` (default hourly, `0` = off).
- Staleness: `staleChanges` entries are `{ kind: 'control', control, change:
changed|removed|renamed, previousId, fromRevision, toRevision, before, after }` (upgrade; a
  renamed control's row moves to the new ID) or `{ kind: 'requirement', requirement, change,
fromRevision, toRevision, before, after }` (spec approval: one `applicability.marked_stale`
  entry per affected subscription, object `<PROJECT>/SUB-<KEY>`). Rows of removed controls stay
  listed (`inRevision: false`) until confirmed; confirming archives them.
- Coverage: `ControlCoverageStatus` (the contract's `CoverageStatus`; renamed because phase 4
  exports `CoverageStatus`). `project_wide` = applicable without requirements; tasks link a
  mapped requirement or one of its criteria. `gaps` counts each control once.
- Context bundle: the `## Controls` section and `meta.controls` (`<KEY>/<controlId>`) appear
  only when the project has at least one subscription (bundles of other projects are
  unchanged). Proposed deviations show "deviation until D proposed, not approved: the control
  applies"; stale mappings carry a STALE note. Golden file:
  `packages/core/test/fixtures/context-controls.golden.md`.
- `getControl(ctx, key, id, { revision?, project? })`: with `project` the default revision is
  the subscribed one and `project: ProjectControlInfo` (applicability, coverage status, tasks,
  open proposals) is added; other revisions or unselected controls need catalog read access.
  REST: `?project=`. `getRequirementTrace` gains `controls` (with `deviationState`, `stale`).
- Search: with a project filter, `type: 'control'` hits come from the project's subscribed
  controls (`project` set).
- Agents: compliance managers list and read every agent of the workspace (to grant catalog
  scopes); managing agents is unchanged.

### Notes from the implementation of T-7.14 part 2 (agent C3, web: project tab "Compliance")

- Files: `api/compliance(-types).ts`, pure helpers `lib/compliance.ts` (permission mirror,
  applicability form + validation mirroring `checkApplicability`, deviation approval mirror of
  `approverRoles`/`qualifies`/`approvalComplete`, deadline window and badges, coverage filters,
  selection mirror of `selectedControls`, upgrade preview, stale rows, `## Controls` parser),
  `pages/compliance/*`, `styles/compliance.css`, strings in `i18n/compliance.{de,en}.ts`
  (spread into `de`/`en`). No backend change.
- Deep link: `?tab=compliance&control=<CATALOG>/<controlId>` opens the decision dialog (trace
  panel, chat decision `deviation.approve` and the table link there). Shortcut `g c`.
- Contributors use the same editor; it sends `POST …/mapping-proposals` instead of `PUT`.
  Field errors come from the client check first and then from `details.issues[].path`.
- The upgrade preview uses `GET /catalogs/:catalog/diff` filtered to the subscribed controls;
  "wird veraltet" = affected controls with a decision (as `upgradeSubscription`).
- Project settings `deviationApproval`/`deviationReminderDays` are only sent when the server
  returns them on the project view.

### Notes from the implementation of T-7.13 part 1 (agent D, MCP)

- Catalog-level tools only so far: `list_controls` (`catalog` required, `revision?`,
  `include_drafts?`, `group?` incl. sub-groups, `include_withdrawn?` default false,
  `offset`/`limit` default 500) returns the groups and a control outline without text;
  `get_control` (`catalog`, `control`, `revision?`, `include_drafts?`) returns the
  `ControlView` (source with licence). Both default to the latest approved revision and mark
  drafts `NOT APPROVED` like `get_spec`. `project` follows in part 2 (with A-M2).
- `propose_catalog_change` requires `note`; its result is the revision summary without
  content plus the diff against the base, and the first text names `request_review`.
- `request_review` takes either `project` + `spec` (+ `reviewers`) or `catalog` (no project,
  no reviewers); `project` and `spec` are therefore optional in the input schema.
- `record_human_decision`: `project` is optional; action `catalog.approve` with target
  `{ catalog, revision }` and no project calls `recordCatalogChatDecision`.
- An approve attempt over MCP has no tool and stays `UNKNOWN_TOOL` (like `approve_spec`);
  `approve_catalog*` hints at `request_review` with `{catalog, revision}` and, with catalog
  scope `propose` and `catalogChatDecisions` ≠ `off`, at `record_human_decision`;
  `approve_deviation*` names the humans who approve deviations. `HUMAN_APPROVAL_REQUIRED`
  comes from the core/REST path.

### Notes from the implementation of T-7.13 part 2 (agent D2, MCP)

- `list_controls` has two modes. With `project` (project scope suffices): `listControls` of
  core plus the project's subscriptions (`catalog`, `revision`, `latestApproved`,
  `upgradeAvailable`, `controlCount`); each control carries `status` (coverage), `stale`,
  `applicability` (`status`, `scope`, `requirements`, `justification`, `decision`,
  `deviation { owner, deadline, state, followUpTask, approvedBy }` only while the status is
  `deviation`, `staleChanges` only when stale, `version`), `tasks` and `openProposals` (a
  count, not the proposals). Filters as REST (`catalog`, `status`, `requirement`, `stale`,
  `scope`), paging `offset`/`limit`. Catalog-only arguments (`revision`, `include_drafts`,
  `group`, `include_withdrawn`) with `project`, project filters without it, or neither
  `project` nor `catalog` → `VALIDATION_FAILED` with a hint.
- `get_control` with `project` passes no revision by default (the subscribed one) and returns
  the `ControlView` with `project: ProjectControlInfo` (incl. open proposals). Extra leading
  texts: the deviation is proposed and not approved; the read revision differs from the
  subscribed one. Unknown or unselected controls need catalog read access (core: `FORBIDDEN`).
- `propose_mapping` (`project`, `catalog`, `control`, `status`, `scope?`, `requirements?`,
  `justification?`, `decision?`, `deviation?`, `note` required). `deviation.ownerEmail` is
  accepted instead of `owner` and resolved against the project members (MCP layer, agents
  have no user ids). The first text states that nothing changed, the current coverage status
  ("stays unmapped"), that a maintainer accepts it in SpecHub, that a deviation still needs its
  approval, and to tell the human.
- `record_human_decision` documents `deviation.approve` (project, target `{catalog, control}`);
  core already handles the action including `deviationApproval`.
- New tool `list_catalogs` (`kind?`): `listCatalogs` (catalogs readable through the catalog
  scope) with `key`, `title`, `description`, `kind`, `source`, `latestApproved`, `openDrafts`,
  `myScope`; an empty result explains catalog scopes and `list_controls` with `project`.
- Unknown-tool hints: `approve_deviation*` additionally names `propose_mapping` and, when the
  project allows chat decisions (`chatDecisions` ≠ `off`, agent scope `propose`),
  `record_human_decision` with `deviation.approve`; `accept_mapping*` / `*proposal*` /
  `*applicab*` approve-like names point to the maintainers and `propose_mapping`.

### Notes from the phase 7 wrap-up (agent A3)

- Acceptance flow (T-7.16): `packages/server/test/compliance-acceptance.test.ts` (8 ordered
  steps, see the test plan below and `docs/final-report.md` section 8). It imports the BSI
  fixture under a random key (the workspace is shared by all test files), switches the
  workspace to catalog solo mode and restores the previous settings afterwards, and runs
  `runDeviationCheck(db, deadline + 1 day)` directly (the job itself is not started in tests).
  `ajv` is resolved from the core package (its dev dependency).
- Flaky `staleness (REQ-2.6)` test in `packages/core/test/compliance.test.ts`: not reproducible
  in 2 + 4 + 8 parallel runs on the build box (also with tiny hook timeouts: the setup takes
  about 0.2 s). The failure mode that fits "only under load" is overlap: vitest's `hookTimeout`
  was the default 10 s while `testTimeout` is 20 s, and the per-test setup of this file (team,
  approved catalog, approved spec, subscription) does more work than most tests; a hook or test
  that overruns its timeout keeps running in the background while the next test starts, and
  `auditOf` took every audit entry written after it started, so the overrunning work's entries
  ended up in the next test's assertion (`['spec.revision_approved',
'applicability.marked_stale']`). Fixes: `hookTimeout` = `testTimeout` (vitest config);
  `auditOf` runs its function under a unique request id (AsyncLocalStorage; `ctx()` contexts
  read it lazily, outside `auditOf` they carry an id of their own) and returns only entries
  with that id or none (system actor); the file's `beforeEach` builds team and catalog in locals
  and publishes them at the end, so an overrunning hook cannot swap them under the next test.
- The deviation job's advisory lock key was 7461002, the same key as the workspace bootstrap
  lock (`ensureDefaultWorkspace`); a bootstrap running at the same time made the job skip
  silently. It is now 7461004.

## Test plan

- Unit (core, no DB): `catalogEditsSchema`, catalog diff incl. `altId` rename, coverage status
  derivation, deviation date rules (boundaries today, +365, +366), context bundle rendering of
  `## Controls` (golden file), parameter insertion rendering.
- OSCAL fixtures in `packages/core/test/fixtures/oscal/` (gzip, with `NOTICE.md` naming source,
  commit, SHA-256 and licence; BSI file CC BY-SA 4.0 with attribution):
  `nist-sp800-53-rev5-catalog.json.gz` from usnistgov/oscal-content commit f0de6d8
  (`NIST_SP-800-53_rev5_catalog.json`, 10,448,237 bytes, about 0.73 MB gzipped, sha256
  `64ca6b4161de51ab…`), `bsi-grundschutzpp-resolved-catalog.json.gz` from
  BSI-Bund/Stand-der-Technik-Bibliothek commit 685defc
  (`control_layer/Grundschutz++/Grundschutz++-resolved_catalog.json`, 5,405,371 bytes, about
  0.52 MB gzipped, sha256 `23a6151516247f91…`), the OSCAL v1.2.3 release assets
  `oscal_catalog_schema.json` (55,199 bytes) and `oscal_component_schema.json` (82,323 bytes),
  and a hand-written `small-catalog.json` (< 10 KB: nested groups, nested controls,
  duplicate ID, withdrawn control, params, unknown fields).
- OSCAL tests: NIST import → 20 groups, 1196 controls, 182 withdrawn, `ac-1` label `AC-1`;
  BSI import → 20 top groups, 140 subgroups, 1001 controls, `GC.1.1` with `sec_level`
  `normal-SdT` and `alt-identifier`; export of an unchanged import equals the source after key
  normalisation except `uuid`, `metadata.last-modified` and `oscal-version` (AC-2.7.1) and
  validates against the v1.2.3 catalog schema (ajv, dev dependency); SoA OSCAL export
  validates against the component schema (AC-2.17.1); `oscal-version` 2.0.0 is rejected;
  NIST import finishes in < 30 s on the build box.
- Notes from the implementation of the pure OSCAL module (T-7.8, `packages/core/src/oscal/`):
  - All counts and SHA-256 prefixes above match the real files. The two OSCAL schemas are stored
    uncompressed (byte-exact, excluded from prettier); `small-catalog.json` stays parseable and
    schema-valid, so the duplicate-ID case is a mutated copy inside the test, and its "unknown
    fields" are valid OSCAL fields outside the modelled subset (params, group parts, metadata
    `roles`/`remarks`, back matter); the OSCAL schema forbids truly unknown keys.
  - Duplicate group or control IDs (one ID space, as in OSCAL) throw `CONFLICT` naming the ID
    (AC-2.1.1), all other problems `VALIDATION_FAILED` with `details.issues[0].path` (JSON path).
  - `ControlDoc.props` holds all OSCAL props in source order, including those mirrored into
    `label`, `withdrawn`, `altId`; rendering reconciles them. The original statement/guidance
    parts stay in `extra.parts` and are re-emitted as long as the stored Markdown equals their
    flattening, otherwise a part with the Markdown as prose is written. `CatalogDocument.extra`
    is the revision's `oscalExtra` (unmodelled metadata under `extra.metadata`); the source
    `uuid` is dropped, each export gets a new one (`renderOscalCatalog(doc, { uuid?,
lastModified?, version?, title? })`).
  - `StatementOfApplicability` (input of `renderOscalComponentDefinition`) is
    `{ project: { key, name, description? }, generatedAt, version?, uuid?, catalogs: [{ key,
title, revision, source?, controls: [{ id, label?, title?, status: applicable |
not_applicable | deviation | unmapped, scope?, requirements?, justification?, decision?,
deviation?: { owner, deadline, state? } }] }] }`. Props in `urn:spechub:oscal` besides the
    ADR-24 six: `decision`, `deviation-state`, `project`, `catalog`, `catalog-revision`;
    `applicability` values use hyphens (`not-applicable`); prop values are single-line, so the
    full justification is also in the implemented requirement's `description`. Component and
    requirement UUIDs are v5 (stable across exports).
- Notes from the implementation of OSCAL wiring, update sources and templates (agent B2,
  T-7.9 catalog part, T-7.10, T-7.11; `services/catalog-oscal.ts`, `services/soa-oscal.ts`):
  - `importCatalog(ctx, { catalog?, oscal, title?, description?, source?, note? })` (`oscal`
    as JSON value or text) parses with `parseOscalCatalog`, validates with
    `catalogDocumentSchema` but stores the parsed document itself (the schema trims titles;
    NIST has a title with a trailing space), creates the catalog when the key is new (key
    absent: `suggestCatalogKey`, made free with a counter, see below; `kind: external`;
    `source.edition`/`publishedAt` from the metadata, given `source` fields win) and always a
    draft revision based on the latest approved one. One audit entry `catalog.imported`
    (`CATALOG/<KEY>/r<n>`, `after` with the revision summary, `catalogCreated`, `oscal: {
title, version, oscalVersion, sha256 }`, `template` for installations). Compliance managers
    only (agents: `FORBIDDEN`). Returns the revision without content. Extra:
    `previewCatalogImport` (`POST /api/v1/catalogs/import/preview`: title, version, counts,
    `suggestedKey`, `catalog`, `exists`, `sha256`) for the UI's preview before import.
    Key suggestion (agent A3, `suggestCatalogKey(document, sourceUuid)`): the key of a shipped
    template whose `catalog.uuid` or document/template title equals the import (BSI fixture →
    `BSIGSPP`, NIST → `NIST80053`), else a known standard named in the title (`KNOWN_STANDARDS`:
    SP 800-53/171/218, CSF, AI RMF, Grundschutz, BSIG, AI Act, DSGVO/GDPR, NIS 2, CRA, DORA,
    ASVS, OWASP LLM, WCAG 2.2, ISO/IEC 27001/27002/42001, PCI DSS, CIS Controls, FedRAMP, HIPAA,
    SOC 2), else an acronym of the significant title words (`catalogKeyFromTitle`: words in
    capitals kept whole, numbers as digits, other words by their initial, stop words and generic
    words such as "catalog"/"controls"/"version" dropped, at most 10 characters, `CATALOG` when
    nothing is left). A taken key gets a counter (`BSIGSPP2`).
    Measured on the build box: NIST import 0.8 s, BSI 0.5 s through the database.
  - `exportCatalog(ctx, key, revision, format, { asTemplate? })` returns `{ catalog, revision,
format, contentType, filename, body }` (REST streams `body` as a download
    `<KEY>-r<n>.oscal.json` / `.md`). OSCAL: `metadata.last-modified` = approval (or creation)
    time; attribution (REQ-2.9) as metadata props `source-licence` and `source-attribution` in
    `urn:spechub:oscal` (single line) and a link `rel: source`, each only when set, so an import
    without source exports unchanged (AC-2.7.1 verified through the database for small, NIST
    and BSI). `asTemplate` on a `textRestricted` catalog with statement/guidance text →
    `CONFLICT` with `details.controls`.
  - Update sources: `PUT …/update-source` (`{ url, interval: daily|weekly (default weekly),
kind?, format? }`, https only unless `WEBHOOK_ALLOW_PRIVATE`; a new URL resets
    `lastCheckedAt`/`last_sha256`), `DELETE` (204), `POST …/update-source/check` →
    `{ catalog, changed, revision?, status, summary? }`. Audit `catalog.update_source_set`,
    `catalog.update_source_removed` (not in the action list above) and one
    `catalog.update_checked` per check (`CATALOG/<KEY>/r<n>` when a draft was created, else
    `CATALOG/<KEY>`; `after` has the diff summary and the changed IDs/fields; the texts via
    `GET …/diff`). `lastStatus`: `unchanged` (same SHA-256), `unchanged content` (new bytes,
    same content as the approved revision), `draft revision N created`, `pending: update
draft revision N is still open` (the open update draft is the one with author kind
    `system`; the new SHA-256 is not remembered so the next check after the decision
    proposes again), `error: …` (HTTP status, SSRF block, timeout, parse errors). The first
    check of a catalog without approved revision creates a draft with the full content.
    Scheduler: `runCatalogUpdateChecks(db, { now?, fetch? })` claims each due source with a
    conditional update of `last_checked_at` (several instances never check twice);
    `startCatalogUpdateWorker` runs it hourly (`CATALOG_UPDATE_INTERVAL_MS`). The update draft's
    author is the system actor "SpecHub catalog update check".
  - Event `catalog.update_available` is in `DOMAIN_EVENT_TYPES`; payload data `{ catalog,
revision, basedOn, version, summary }`, one event per project subscribed to the catalog.
    Recipients come from M2's typed `subscribedProjects` (event test enabled). The web UI (agent C) still needs the event in `WEBHOOK_EVENTS` and i18n.
  - Templates live in `packages/core/templates/catalogs/<KEY>/` (not `templates/catalogs/` at
    the repository root, so the image's `COPY packages` ships them) with `catalog.json.gz`,
    `template.json` (key, title, description, language, source) and `NOTICE.md`: `BSIGSPP`,
    `EUAIACT` (English), `EUAIACTDE` (German), `NIST80053`. The AI Act is built from the
    Official Journal XHTML (Cellar, CELEX 32024R1689) by `scripts/build-eu-ai-act-template.py`:
    13 chapters and 16 sections as groups (`Ch.III`, `Ch.III.Sec.2`), 113 articles (`Art.13`,
    label `Article 13`/`Artikel 13`) and 13 annexes (`Annex.III`, group `Annexes`) with full
    text. Added later (agent T): `GDPR`/`DSGVO`, `NIS2`/`NIS2DE`, `CRA`/`CRADE` (CRA Annex I
    as group `Annex.I` with one control per requirement) by `scripts/build-eu-oj-templates.py`,
    `BSIG2025` (gesetze-im-internet.de XML) by `scripts/build-bsig-template.py`, `NISTCSF2`,
    `NISTSSDF`, `NISTAIRMF` (NIST CPRT JSON) by `scripts/build-nist-cprt-templates.py`,
    `OWASPASVS` (5.0.0) and `OWASPLLM10` (2025) by `scripts/build-owasp-templates.py`; every
    template is parsed, round-tripped and schema-validated in `oscal.test.ts`.
    `GET /api/v1/catalogs/templates` → `{ key, title, description, language, source,
notice, installed }` (every human; agents with a catalog scope);
    `POST /api/v1/catalogs/templates/{key}/install` (`{ catalog? }`, compliance managers) →
    draft revision 1, `CONFLICT` if the key exists. No seeding.
  - SoA OSCAL (REQ-2.17): `exportSoaOscal(ctx, projectKey, { load? })` renders a
    `StatementOfApplicability`; the default loader is M2's `getStatementOfApplicability`.
- Integration (real Postgres): AC-2.1.1, AC-2.2.1, AC-2.3.1, AC-2.4.1, AC-2.4.2, AC-2.5.1,
  AC-2.6.1, AC-2.8.1 (local HTTP server serving a changed fixture), AC-2.9.1, AC-2.10.1,
  AC-2.11.1, AC-2.12.1/2, AC-2.13.1–3 (deviation job with injected `now`), AC-2.14.1/2,
  AC-2.15.1/2, AC-2.16.1/2 (MCP SDK client over HTTP), AC-2.17.1; permission matrix rows for
  compliance manager, maintainer, contributor, reader, `read`/`propose` agents.
- Acceptance flow (extends `acceptance.test.ts` or a new `compliance-acceptance.test.ts`):
  import BSI fixture → approve (solo override) → subscribe → agent proposes a mapping via MCP
  → human accepts → task bundle contains the control → deviation passes its deadline →
  coverage shows the gap → SoA OSCAL export validates.
- The markdown round-trip, seed and decision-count tests are updated whenever ADRs are added.

## Implementation split (parallel agents)

| Agent               | Scope                                                                                                                                                                                                            | Depends on                                                                                |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| A – backend catalog | M1: migration 0011, workspace roles/settings, catalogs, revisions, edits, diff, approval (solo, chat), comments target, agent catalog scopes, REST for catalogs, audit, search                                   | phase 6 merged, migration 0008 (chat decisions) merged                                    |
|                     | M2: migration 0012, subscriptions, applicability, proposals, deviations + job, staleness, coverage, SoA (CSV/JSON/Markdown), context bundle section, requirement trace, REST for projects, events                | M1                                                                                        |
| B – OSCAL           | `packages/core/src/oscal/` pure parse/render against `CatalogDocument` (starts at once), fixtures + schema tests; then `importCatalog`/`exportCatalog`, SoA OSCAL, update sources, templates (NIST, BSI, AI Act) | contract only for the pure module; A-M1 for wiring; A-M2 for SoA OSCAL                    |
| C – web UI          | catalog area, workspace admin, project tab "Compliance", trace/bundle/search additions, i18n; works against the contract with UI notes like earlier phases                                                       | A-M1 routes for catalogs, A-M2 routes for projects                                        |
| D – MCP             | four tools, `request_review` for catalogs, unknown-tool hints, MCP integration tests                                                                                                                             | A-M1 (`get_control`, `propose_catalog_change`), A-M2 (`list_controls`, `propose_mapping`) |

A starts first; B starts in parallel with the pure OSCAL module; C and D start when A-M1 is
merged. The acceptance flow test is written by A after B, C and D are merged. ISO skeletons
(T-7.7) stay blocked until the legal check.
