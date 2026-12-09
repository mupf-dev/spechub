# Phase 4 contract – plans, tasks, stale marking, coverage

Conventions from phases 1–3 apply unchanged (problem+json, ETag/If-Match, `{ items, nextCursor }`,
ISO dates, `X-Requested-With: spechub`, exactly one audit entry per write, permissions only in
core, audit object ids as paths `KEY/PLAN-n`, `KEY/TASK-n`).

## Domain rules

- **Plan** `PLAN-<n>` (project counter `plan`) belongs to exactly one spec and is bound to one
  **approved** revision of it (REQ-1.9, `VALIDATION_FAILED`/`INVALID_TRANSITION` otherwise).
  Fields: title, approach (Markdown), specKey, revision, stale, staleSince, version. Several plans
  per spec allowed. Create/edit: contributor+; agents cannot create plans.
- **Task** `TASK-<n>` (project counter `task`, unique per project) belongs to one plan. Fields:
  title, description (Markdown), requirements: `REQ-…`[], criteria: `AC-…`[] (must exist in the
  plan's revision; a criterion implies its requirement is listed or is added automatically),
  dependsOn: `TASK-…`[] (same plan only, cycle → `VALIDATION_FAILED` naming the cycle, AC-1.10.1),
  status `todo|in_progress|blocked|in_review|done`, assignee `{ kind: 'human'|'agent', id, label } | null`,
  notes (Markdown, assignee notes), evidence `[{ id, type: 'pr'|'commit'|'test_run'|'other', url, label?, addedBy, addedAt }]`
  (http(s) URL required, AC-1.10.2), stale, staleSince, staleChanges (stored diff), revision
  (the revision the task is aligned to), version.
- **Status rules**: any transition allowed between non-done states for contributor+; `done`
  requires at least one evidence entry or `force` by maintainer+ (audited); a task whose
  dependencies are not `done` cannot move to `in_progress` → `INVALID_TRANSITION` with hint
  naming them (blocked state remains allowed). Agents (`propose`, wired in phase 5 – use faked
  AgentActor in tests): `claimTask` (unassigned or own → assign self, `in_progress`),
  `updateTask` limited to status (not `done`; agents set `in_review`), notes, add evidence;
  they cannot create/delete tasks or change links.
- **Stale marking (ADR-15)**: in the same transaction as a revision approval, for every plan of
  that spec bound to an older revision: plan `stale = true`; for each task compute
  `changedKeys(diff(task.revision, new))` ∩ task links → if non-empty: task `stale = true`,
  `staleChanges = [{ key, change, before, after }]`. Removed keys count as changed. Audit: one
  entry `plan.marked_stale` per plan (before/after include the affected task keys) – this is
  part of the approval write; it is acceptable that the approval transaction appends these
  extra entries (document in ADR-15 consequences).
- **Rebase**: `rebaseTask` (contributor+ or propose agent on own task): links must all exist in
  the latest approved revision (else `VALIDATION_FAILED` listing missing keys with hint to
  unlink), sets revision = latest approved, clears stale. `rebasePlan` (contributor+): plan
  revision = latest approved, clears plan stale; allowed only when no task of the plan is still
  stale unless `force` by maintainer+.
- **Coverage (REQ-1.12)** for a spec + revision (default latest approved): every requirement and
  criterion with status `uncovered` (no task links it), `covered` (linked by ≥1 non-done task),
  `done` (all linking tasks done), `evidenced` (done and every linking task has evidence),
  plus linking task keys; summary counts. Criteria are covered only by tasks linking the
  criterion itself; a requirement is covered if a task links it or any of its criteria.
- **Traceability**: `getRequirementTrace` gains `tasks: [{ key, status, stale, evidence }]`;
  new `getTaskTrace` → task + requirement/criterion texts + decisions linked to those
  requirements. Questions with `task` target are now validated against existing tasks. External
  refs may target `{ task }`. Search includes tasks (`type: 'task'`, title + description + notes).
- Audit actions: `plan.created`, `plan.updated`, `plan.marked_stale`, `plan.rebased`,
  `task.created`, `task.updated`, `task.status_changed`, `task.claimed`, `task.evidence_added`,
  `task.evidence_removed`, `task.rebased`, `task.deleted` (only `todo` tasks without evidence,
  maintainer+). Domain event stub: write `task.status_changed` with old/new status so phase 6
  webhooks can use it.

## Core exports (additions)

```ts
createPlan(ctx, projectKey, input: { spec: string; revision?: number; title: string; approach?: string }): Promise<PlanView>
listPlans(ctx, projectKey, filter?: { spec?: string; stale?: boolean }): Promise<PlanSummary[]>
getPlan(ctx, projectKey, planKey): Promise<PlanView>            // includes tasks (TaskSummary[])
updatePlan(ctx, projectKey, planKey, input: { title?; approach? }, expectedVersion): Promise<PlanView>
rebasePlan(ctx, projectKey, planKey, expectedVersion, opts?: { force?: boolean }): Promise<PlanView>
createTask(ctx, projectKey, planKey, input: TaskInput): Promise<TaskView>
getTask(ctx, projectKey, taskKey): Promise<TaskView>
listTasks(ctx, projectKey, filter?: { plan?; spec?; status?: TaskStatus[]; assignee?: 'me'|string; stale?: boolean; requirement?: string }): Promise<TaskSummary[]>
updateTask(ctx, projectKey, taskKey, input: Partial<TaskInput> & { status?: TaskStatus; notes?: string; assignee?: AssigneeInput | null; force?: boolean }, expectedVersion): Promise<TaskView>
claimTask(ctx, projectKey, taskKey, expectedVersion?): Promise<TaskView>
addTaskEvidence(ctx, projectKey, taskKey, input: { type; url; label? }): Promise<TaskView>
removeTaskEvidence(ctx, projectKey, taskKey, evidenceId): Promise<TaskView>
rebaseTask(ctx, projectKey, taskKey, expectedVersion): Promise<TaskView>
deleteTask(ctx, projectKey, taskKey, expectedVersion): Promise<void>
getCoverage(ctx, projectKey, specKey, revision?: number): Promise<CoverageView>
getTaskTrace(ctx, projectKey, taskKey): Promise<TaskTraceView>
// TaskInput = { title; description?; requirements?: string[]; criteria?: string[]; dependsOn?: string[] }
// AssigneeInput = { kind: 'human'; userId } | { kind: 'agent'; agentId }   (agents table arrives in phase 5: store id+label)
// TaskView = { key, plan, spec, revision, title, description, requirements, criteria, dependsOn, dependents, status, assignee, notes, evidence, stale, staleSince, staleChanges, version, createdAt, updatedAt }
// TaskSummary = { key, plan, title, status, assignee, stale, requirements, criteria, evidenceCount }
// PlanView = { key, spec, revision, latestApprovedRevision, title, approach, stale, staleSince, version, createdAt, tasks: TaskSummary[] }
// CoverageView = { spec, revision, summary: { requirements: {total, uncovered, covered, done, evidenced}, criteria: {...} },
//                  requirements: [{ key, priority, status, tasks: string[], criteria: [{ key, status, tasks: string[] }] }] }
```

## REST (additions)

| Method           | Path                                                                               | Service                                      |
| ---------------- | ---------------------------------------------------------------------------------- | -------------------------------------------- |
| GET/POST         | /api/v1/projects/:key/plans (`?spec=&stale=`)                                      | listPlans / createPlan                       |
| GET/PATCH        | /api/v1/projects/:key/plans/:plan                                                  | getPlan / updatePlan (If-Match)              |
| POST             | /api/v1/projects/:key/plans/:plan/rebase `{ force? }`                              | rebasePlan (If-Match)                        |
| POST             | /api/v1/projects/:key/plans/:plan/tasks                                            | createTask                                   |
| GET              | /api/v1/projects/:key/tasks (`?plan=&spec=&status=&assignee=&stale=&requirement=`) | listTasks                                    |
| GET/PATCH/DELETE | /api/v1/projects/:key/tasks/:task                                                  | getTask / updateTask / deleteTask (If-Match) |
| POST             | /api/v1/projects/:key/tasks/:task/claim                                            | claimTask (If-Match optional)                |
| POST             | /api/v1/projects/:key/tasks/:task/evidence                                         | addTaskEvidence                              |
| DELETE           | /api/v1/projects/:key/tasks/:task/evidence/:id                                     | removeTaskEvidence                           |
| POST             | /api/v1/projects/:key/tasks/:task/rebase                                           | rebaseTask (If-Match)                        |
| GET              | /api/v1/projects/:key/tasks/:task/trace                                            | getTaskTrace                                 |
| GET              | /api/v1/projects/:key/specs/:spec/coverage?revision=                               | getCoverage                                  |
| GET/POST         | /api/v1/projects/:key/tasks/:task/external-refs                                    | list / add external refs on tasks            |

## UI (additions)

Plans tab in the project (list incl. stale badge; create plan for an approved revision); plan
page (approach editor, task board/list grouped by status with keyboard navigation, create task
with requirement/criterion picker and dependency picker, stale banner with "auf Revision N
umstellen"); task detail (fields, status buttons, assignee picker incl. "mir zuweisen", notes,
evidence list + add, stale banner showing staleChanges diff + rebase, questions on the task,
external refs, history link); coverage view on the spec page (tab or panel; requirement and
criterion rows coloured by status, filter "nur nicht abgedeckt", links to tasks); requirement
trace panel shows tasks; search shows tasks.

## UI notes

Added by the web agent (phase 4); readings the UI relies on where the contract leaves the shape
open. The UI tolerates the alternatives named here; the server side should confirm one.

1. **List shapes**: `GET .../plans`, `GET .../tasks` and `GET .../tasks/:task/external-refs` are
   accepted as `{ items, nextCursor }` or as a bare array (as in phase 3). `status` in
   `GET .../tasks` is sent comma-separated.
2. **`PlanSummary`** is not defined. The UI reads `{ key, spec, revision, title, stale,
staleSince?, createdAt?, latestApprovedRevision? }` plus task counts from `taskCounts`
   (`Record<TaskStatus, number>`), else from `tasks[].status`, else `taskCount` (total only).
   Recommended: `taskCounts`.
3. **`staleChanges[].before/after`**: read as plain text, as `{ text, priority? }` (requirements)
   or `null` (added/removed). `change` uses the diff kinds `added|removed|changed`; anything
   else is derived from which side is null. The UI renders the stored diff as before/after text
   diff (no extra request).
4. **`getTaskTrace`** shape is only sketched. The UI reads
   `{ task?, requirements?: [{ key, priority?, text, criteria?: [{ key, text }] }],
criteria?: [{ key, text, requirement? }], decisions?: DecisionSummary[] }`; missing parts
   show as "–". Criterion texts may come either nested or flat.
5. **Requirement trace `tasks[].evidence`**: read as count, boolean or list; `title` is used when
   present (recommended, the panel otherwise shows only the key).
6. **Plan stale banner**: the changed REQ keys are computed client-side from
   `GET .../specs/:spec/diff?from=<plan.revision>&to=<latestApprovedRevision>` (requirements
   whose text, priority or criteria changed, or that were added/removed). Stale tasks come from
   `PlanView.tasks[].stale`. "Plan auf Revision N umstellen" sends `{}`; when stale tasks remain
   the button is offered to maintainers only and sends `{ force: true }` after confirmation.
7. **Status changes**: `PATCH .../tasks/:task` with `{ status }` (If-Match); a maintainer's
   `done` without evidence sends `{ status: 'done', force: true }`. The UI pre-explains the
   dependency gate (dependency statuses from `PlanView.tasks`) and the evidence rule; the
   server's `INVALID_TRANSITION` / `VALIDATION_FAILED` detail and hint are shown as returned.
8. **Assignee**: the picker offers project members with role ≥ contributor and sends
   `{ assignee: { kind: 'human', userId } }` or `{ assignee: null }`; "mir zuweisen" sends the
   signed-in user's id (`/auth/me`). An agent assignee is shown and kept as option until agents
   are listable (phase 5).
9. **Evidence removal**: `DELETE .../evidence/:id` may answer the updated `TaskView` or 204; both
   work (the UI refetches on 204).
10. **Task questions**: `POST .../questions` with `{ task, text, blocking }`. For answered task
    questions only "ADR-Entwurf erzeugen" is offered (no change draft, which needs a spec).
11. **History**: audit object types `plan` and `task` with ids `KEY/PLAN-n`, `KEY/TASK-n`; UI
    routes `/projects/:key/plans/:plan`, `/projects/:key/tasks/:task`,
    `/projects/:key/history/{plan|task}/<id>`.
12. **Coverage** without an approved revision is not requested (the panel explains it); the
    revision selector offers approved and superseded revisions. Requirement/criterion texts
    come from `GET .../revisions/:n` (coverage rows carry no texts).
13. **Search**: hits with `type: 'task'` are grouped as "Aufgaben" and open the task page.
14. **Traceability UX additions** (docs/ux/traceability-ux.md, B3/B4, additive):
    `RequirementTrace` gains `latestApprovedRevision: number | null` and
    `state: 'current' | 'removed' | 'draft_only'` (current = in the latest approved revision;
    removed = only in earlier approved ones; draft_only = never approved) and accepts
    `?revision=n` (texts and criteria from revision n, 404 when the requirement is not in it).
    Without `revision` the texts come from the latest approved revision containing it, else
    the latest revision. `TraceTask` (requirement and decision traces) gains `plan` and
    `evidenceItems: [{ type, url, label }]`; `evidence` stays the count.
