# Phase 3 contract – review and approval, questions, audit log

Conventions from phases 1–2 apply (problem+json, ETag/If-Match, `{ items, nextCursor }`, ISO
dates, `X-Requested-With: spechub`, one audit entry per write, permissions only in core).

## Domain rules

- **Review request** on a revision in `in_review`: `{ reviewers: userId[] }` (humans with
  project role ≥ contributor; agents cannot be reviewers). Submitting a revision may include
  reviewers. A revision has at most one open review request; re-requesting replaces reviewers.
  Reviewers see the request in `GET /api/v1/me/reviews`.
- **Approvals** move from `spec_revisions.approved_by text[]` to a table
  `revision_approvals(revision_id, user_id, approved_at)` (migration 0003; keep `approved_by`
  as derived display names for export compatibility). Required approvals per project
  (`requiredApprovals`), author excluded unless `authorMayApprove`. Same user twice →
  `CONFLICT`. Withdrawing a revision clears approvals and closes the review request.
- **Approval gate** (REQ-1.14): approval is rejected with `APPROVAL_BLOCKED` (409) and
  `details: { openComments: [{id, anchor}], blockingQuestions: [{id}] }` and a hint, if any
  comment thread on the revision is unresolved or any open blocking question exists on the spec.
  Human-only and base checks stay as in phase 1. When the last required approval arrives, the
  revision becomes `approved` (supersede logic unchanged).
- **Solo mode** (REQ-1.28, ADR-20, migration 0005): project setting `approvalMode: 'team'|'solo'`
  (default `team`; `PATCH /projects/:key`, admin only, audited as `project.updated`). In `solo`
  the effective required approvals is 1 and the author may approve (stored `requiredApprovals`/
  `authorMayApprove` stay for switching back). Open points then need
  `approveRevision(..., { override: { reason } })` (REST body `{ override: { reason } }`; reason
  trimmed, 1..2000 chars, else `VALIDATION_FAILED` with hint). Without override →
  `APPROVAL_BLOCKED` with the usual details plus `solo: true, overrideAllowed: true` and a solo
  hint. Override in team mode → `VALIDATION_FAILED`. The override (reason, open points snapshot)
  is stored on `revision_approvals` and written to the audit entry's `after.override`; it is only
  recorded if there were open points. Agents: always `HUMAN_APPROVAL_REQUIRED`. Decisions have no
  self-accept restriction, so the proposer may accept in both modes.
- **Comments** anchored at `{ kind: 'section', key: 'context'|'goals'|'nonGoals'|'constraints'|'openQuestions' }`,
  `{ kind: 'requirement', key: 'REQ-n.m' }` or `{ kind: 'criterion', key: 'AC-n.m.k' }` on a
  specific revision. Threads: root comment + replies; resolve/reopen on the thread (by author
  of the root, the revision author, or maintainer+). Comments are Markdown, editable by their
  author until the thread is resolved; never deleted (audited). Readers cannot comment;
  `propose` agents can comment and reply but not resolve threads they did not open.
- **Questions** on a spec (optionally anchored like comments) or on a task (`task: 'TASK-n'`
  text, phase 4 validates): `{ text, blocking: boolean }`, status `open` → `answered`
  (answer Markdown + answeredBy + answeredAt; answering is human contributor+; agents may ask
  but not answer). Answered questions stay permanently attached to the spec. Reopen allowed
  for maintainer+. From an answered question: `createDecisionFromQuestion` (proposed ADR with
  context = question + answer, linked to the spec/anchor requirement, origin = the human) and
  `createDraftFromQuestion` (new draft revision based on latest approved, `openQuestions`
  section gets the Q/A appended; returns the draft) – both link back to the question
  (`question.followUps: [{type:'decision'|'revision', key}]`).
- **Audit**: per-object history and project-wide listing with filters (actor kind, actor id,
  action prefix, object type/id, time range), cursor pagination (by id), export CSV and JSON
  (same filters, streamed), and `verifyAuditChain(projectKey?)` that recomputes hashes over the
  whole chain and returns `{ ok, checked, firstBrokenId? }`. Audit read: maintainer+ project
  wide; any member for single objects they can see. Workspace admins: everything.
- **Session secret**: add `SESSION_SECRET` (≥32 chars) to core config; required in production;
  dev default random per process with a warning log. The server uses it for the OIDC
  state cookie signature.
- New audit actions: `review.requested`, `review.approval_added`, `comment.created`,
  `comment.edited`, `comment.thread_resolved`, `comment.thread_reopened`, `question.asked`,
  `question.answered`, `question.reopened`, `question.followup_created`.

## Core exports (additions)

```ts
requestReview(ctx, projectKey, specKey, revision, reviewers: string[]): Promise<ReviewView>
getReview(ctx, projectKey, specKey, revision): Promise<ReviewView | null>
listMyReviews(ctx): Promise<MyReviewItem[]>
// approveRevision keeps its signature; now records an approval and applies the gate.
listComments(ctx, projectKey, specKey, revision, opts?: { includeResolved?: boolean }): Promise<CommentThreadView[]>
addComment(ctx, projectKey, specKey, revision, input: { anchor: Anchor; body: string; parentId?: string }): Promise<CommentView>
editComment(ctx, projectKey, commentId, body, expectedVersion): Promise<CommentView>
resolveThread(ctx, projectKey, threadId, resolved: boolean): Promise<CommentThreadView>
askQuestion(ctx, projectKey, target: { spec: string; anchor?: Anchor } | { task: string }, input: { text: string; blocking?: boolean }): Promise<QuestionView>
answerQuestion(ctx, projectKey, questionId, answer: string, expectedVersion): Promise<QuestionView>
reopenQuestion(ctx, projectKey, questionId, expectedVersion): Promise<QuestionView>
listQuestions(ctx, projectKey, filter?: { spec?: string; task?: string; status?: 'open'|'answered'; blocking?: boolean }): Promise<QuestionView[]>
createDecisionFromQuestion(ctx, projectKey, questionId): Promise<DecisionView>
createDraftFromQuestion(ctx, projectKey, questionId): Promise<SpecView>
listAudit(ctx, projectKey | null, filter: AuditFilter, page: { limit?: number; cursor?: string }): Promise<{ items: AuditEntryView[]; nextCursor: string | null }>
getObjectHistory(ctx, projectKey, objectType, objectId): Promise<AuditEntryView[]>
exportAudit(ctx, projectKey | null, filter, format: 'csv'|'json'): AsyncIterable<string>
verifyAuditChain(ctx): Promise<{ ok: boolean; checked: number; firstBrokenId: string | null }>  // workspace admin
// Anchor = { kind: 'section'|'requirement'|'criterion'; key: string }
// ReviewView = { revision, reviewers: {userId, displayName, approvedAt: string|null, override, overrideReason}[], requiredApprovals (effective), approvals: number, approvalDetails: ApprovalView[], approvedWithOverride, approvalMode, open: boolean, requestedBy, requestedAt }
// ApprovalView = { userId, displayName, approvedAt, override: boolean, overrideReason: string|null, openPoints: {openComments, blockingQuestions}|null }
// SpecView.revision additionally carries approvals: ApprovalView[] and approvedWithOverride: boolean
// CommentView = { id, threadId, parentId, anchor, body, author, authorKind, createdAt, editedAt, version }
// CommentThreadView = { id, anchor, resolved, resolvedBy, resolvedAt, comments: CommentView[] }
// QuestionView = { id, spec: string|null, task: string|null, anchor: Anchor|null, text, blocking, status, askedBy, askedByKind, askedAt, answer, answeredBy, answeredAt, followUps: {type, key}[], version }
// AuditEntryView = { id, at, projectKey, actor: {kind, id, label, tokenId}, action, objectType, objectId, before, after, requestId }
```

## REST (additions)

| Method   | Path                                                                                                        | Service                     |
| -------- | ----------------------------------------------------------------------------------------------------------- | --------------------------- |
| POST/GET | /api/v1/projects/:key/specs/:spec/revisions/:n/review `{ reviewers }`                                       | requestReview / getReview   |
| GET      | /api/v1/me/reviews                                                                                          | listMyReviews               |
| GET/POST | /api/v1/projects/:key/specs/:spec/revisions/:n/comments                                                     | listComments / addComment   |
| PATCH    | /api/v1/projects/:key/comments/:id `{ body }` (If-Match)                                                    | editComment                 |
| POST     | /api/v1/projects/:key/comment-threads/:id/resolve `{ resolved }`                                            | resolveThread               |
| GET/POST | /api/v1/projects/:key/questions (`?spec=&task=&status=&blocking=`)                                          | listQuestions / askQuestion |
| POST     | /api/v1/projects/:key/questions/:id/answer `{ answer }` (If-Match)                                          | answerQuestion              |
| POST     | /api/v1/projects/:key/questions/:id/reopen (If-Match)                                                       | reopenQuestion              |
| POST     | /api/v1/projects/:key/questions/:id/decision                                                                | createDecisionFromQuestion  |
| POST     | /api/v1/projects/:key/questions/:id/draft                                                                   | createDraftFromQuestion     |
| GET      | /api/v1/projects/:key/audit (`?actorKind=&actorId=&action=&objectType=&objectId=&from=&to=&limit=&cursor=`) | listAudit                   |
| GET      | /api/v1/projects/:key/audit/export?format=csv\|json (+filters)                                              | exportAudit (attachment)    |
| GET      | /api/v1/projects/:key/history/:objectType/:objectId                                                         | getObjectHistory            |
| GET      | /api/v1/audit/verify                                                                                        | verifyAuditChain            |

## UI (additions)

Review panel on the revision (request review with reviewer picker, approvals x/y, approve
button shows gate reasons from `APPROVAL_BLOCKED` details); "Meine Reviews" in the top bar;
inline comment threads at sections/requirements/criteria (add, reply, edit, resolve/reopen,
show resolved toggle); questions panel on the spec (ask with blocking flag and anchor, answer,
reopen, follow-ups "ADR-Entwurf erzeugen" / "Änderungsentwurf erzeugen"); history tab per
object (spec, revision, decision) and project audit page (filters, export CSV/JSON, actor
shown as Mensch/Agent with token id); admin: chain verify button.

## UI notes

Added by the web agent (phase 3); clarifications the UI relies on, to be confirmed by the
server side. The UI tolerates both readings where noted.

1. **List shapes**: `GET .../comments`, `GET .../questions`, `GET /me/reviews` and
   `GET .../history/...` are accepted as `{ items, nextCursor }` or as a bare array.
   `GET .../audit` must return `{ items, nextCursor }` (cursor paging).
2. **`MyReviewItem`** is not defined in the contract. The UI reads
   `{ project, spec, revision, title?, requestedBy?, requestedAt?, approvals?,
requiredApprovals?, approvedByMe? }` (project and spec as keys). The top-bar badge counts
   items without `approvedByMe: true`.
3. **No review yet**: `GET .../revisions/:n/review` may answer `null` (200) or 404; both mean
   "no review requested".
4. **Comments**: resolved threads are requested with `?includeResolved=true`. A reply is posted
   with `parentId` = id of the thread's root comment. `CommentView.author` is shown as display
   name; to recognise own comments the UI uses an optional `authorId` and otherwise compares
   `author` with the user's id or display name – adding `authorId` is recommended.
   `RevisionView.author` is compared the same way (revision author may resolve threads).
5. **`APPROVAL_BLOCKED`** details are read from `problem.details.openComments[].{id, anchor}`
   and `problem.details.blockingQuestions[].{id}` (bare id strings are tolerated). The UI looks
   for the DOM ids `thread-<id>` / `comment-<id>`, so `openComments[].id` should be the thread
   id (or the root comment id). Approval itself still uses `POST .../revisions/:n/approve`.
6. **Ask question body**: `POST .../questions` is sent flat as
   `{ spec, anchor?, text, blocking }` (task questions: `{ task, text, blocking }`, unused by
   the UI).
7. **Question follow-ups**: `followUps[].key` for `type: 'decision'` is the ADR key; for
   `type: 'revision'` the UI takes the trailing number (`4`, `r4`, `SPEC-1/4` all work).
   `createDraftFromQuestion` returns a `SpecView`; the UI opens its draft in the editor.
8. **History object ids**: the UI uses the audit object ids written by core
   (`<PROJECT>/<SPEC-n>` for `spec`, `<PROJECT>/<SPEC-n>/<rev>` for `spec_revision`,
   `<PROJECT>/<ADR-n>` for `decision`) and sends them URL-encoded as one path segment:
   `GET /api/v1/projects/SH/history/spec_revision/SH%2FSPEC-1%2F3`. The server should decode
   `%2F` in `:objectId` (Fastify does by default). UI route:
   `/projects/:key/history/:objectType/<id without project prefix>`.
9. **Audit filter**: `from`/`to` are ISO timestamps (UI converts local time), `action` is a
   prefix. Export is a plain link (`<a download>`) with the same query plus `format`.
10. **Chain verify**: the button is shown only when `/auth/me` returns
    `isWorkspaceAdmin: true`; `AuditActor.id` and `tokenId` may be `null`.
