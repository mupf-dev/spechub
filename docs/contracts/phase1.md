# Phase 1 contract – core services and REST routes

Binding interface between `packages/core` (service layer), `packages/server` (REST + auth)
and `packages/web` (UI). Change only together with all consumers.

## Core exports (`@spechub/core`)

```ts
// config, db, errors, actor, permissions, model, markdown, diff, audit: already present
export function createDb(url: string, max?: number): Db;
export function migrateToLatest(db: Db): Promise<string[]>;
export function isReady(db: Db): Promise<boolean>;

// users & sessions (services/users.ts)
export function ensureDefaultWorkspace(db: Db): Promise<{ id: string }>;
export function upsertOidcUser(
  db: Db,
  p: {
    issuer: string;
    subject: string;
    email: string | null;
    displayName: string;
    bootstrapAdminEmail?: string;
  },
): Promise<UserRow>;
export function createSession(
  db: Db,
  userId: string,
  ttlHours: number,
): Promise<{ token: string; expiresAt: Date }>; // token = random, only hash stored
export function resolveSession(
  db: Db,
  token: string,
  idleMinutes: number,
): Promise<HumanActor | null>; // updates last_seen_at
export function deleteSession(db: Db, token: string): Promise<void>;
export function listUsers(ctx: ServiceContext): Promise<UserView[]>; // humans only
// UserView = { id, displayName, email, isWorkspaceAdmin }

// projects (services/projects.ts)
export function createProject(
  ctx,
  input: z.input<typeof createProjectSchema>,
): Promise<ProjectView>; // any human; creator becomes admin; agents -> FORBIDDEN
export function listProjects(ctx): Promise<ProjectView[]>;
export function getProject(ctx, key: string): Promise<ProjectView>;
export function updateProject(
  ctx,
  key,
  input: z.input<typeof updateProjectSchema>,
  expectedVersion: number | undefined,
): Promise<ProjectView>; // admin
export function listMembers(ctx, key): Promise<MemberView[]>;
export function setMember(ctx, key, userId: string, role: ProjectRole | null): Promise<void>; // admin; null removes; last admin cannot be removed
// ProjectView = { key, name, description, requiredApprovals, authorMayApprove, approvalMode: 'team'|'solo', version, createdAt, myRole: ProjectRole | null }  // approvalMode: REQ-1.28, see phase3.md "Solo mode"
// MemberView = { userId, displayName, email, role }

// specs (services/specs.ts)
export function createSpec(
  ctx,
  projectKey,
  input: z.input<typeof createSpecSchema>,
): Promise<SpecView>; // revision 1 = draft, based_on null
export function listSpecs(
  ctx,
  projectKey,
  opts?: { includeArchived?: boolean },
): Promise<SpecSummary[]>;
export function getSpec(
  ctx,
  projectKey,
  specKey,
  opts?: { revision?: number | 'approved' | 'latest' },
): Promise<SpecView>;
//   default 'approved' (latest approved; if none -> latest revision, flagged approved=false)
export function listRevisions(ctx, projectKey, specKey): Promise<RevisionSummary[]>;
export function updateSpecMeta(
  ctx,
  projectKey,
  specKey,
  input: z.input<typeof updateSpecMetaSchema>,
  expectedVersion,
): Promise<SpecView>;
export function createDraft(
  ctx,
  projectKey,
  specKey,
  opts?: { content?: SpecContentInput },
): Promise<SpecView>; // based on latest approved; copies content if none given
export function updateDraft(
  ctx,
  projectKey,
  specKey,
  revision: number,
  content: SpecContentInput,
  expectedVersion,
): Promise<SpecView>;
export function submitRevision(
  ctx,
  projectKey,
  specKey,
  revision,
  expectedVersion,
): Promise<SpecView>; // draft -> in_review
export function withdrawRevision(
  ctx,
  projectKey,
  specKey,
  revision,
  expectedVersion,
): Promise<SpecView>; // in_review -> draft
export function approveRevision(
  ctx,
  projectKey,
  specKey,
  revision,
  expectedVersion,
): Promise<SpecView>; // in_review -> approved; previous approved -> superseded
export function rejectRevision(
  ctx,
  projectKey,
  specKey,
  revision,
  expectedVersion,
): Promise<SpecView>; // in_review -> rejected (maintainer)
export function archiveSpec(ctx, projectKey, specKey, expectedVersion): Promise<SpecView>;
export function diffRevisions(
  ctx,
  projectKey,
  specKey,
  from: number,
  to: number,
): Promise<SpecDiff>;
export function exportSpec(
  ctx,
  projectKey,
  specKey,
  revision?: number | 'approved' | 'latest',
): Promise<{ filename: string; markdown: string }>;
export function importSpec(ctx, projectKey, markdown: string): Promise<SpecView>; // human maintainer+; keeps SPEC number (CONFLICT if taken), revision number, status, approval data

// SpecView = { key, number, title, owner, tags, archived, version /* spec meta version */,
//   revision: { number, status, basedOn, baseOutdated: boolean, approved: boolean, author: string, authorKind,
//               createdAt, submittedAt, approvedAt, approvedBy: string[], version },
//   content: { context, goals, nonGoals, constraints, openQuestions,
//              requirements: { key, number, priority, text, criteria: { key, number, text }[] }[] },
//   latestApprovedRevision: number | null }
// SpecSummary = { key, number, title, owner, tags, archived, latestApprovedRevision, latestRevision, latestStatus, openDrafts: number }
// RevisionSummary = { number, status, basedOn, author, createdAt, approvedAt, version }
```

Rules (see ADR-7, ADR-8): only drafts are editable; agents may edit only drafts they authored;
author may not approve unless `authorMayApprove`; only humans with maintainer/admin approve
(`HUMAN_APPROVAL_REQUIRED` for agents); approval of a draft whose `basedOn` is not the
latest approved revision -> `BASE_OUTDATED`; requirement/criterion numbers given in input
must exist in the draft or its base, otherwise `VALIDATION_FAILED`; numbers never reused.
Every write appends exactly one audit entry via `appendAudit` in the same transaction.
Action names: `project.created`, `project.updated`, `project.member_set`, `spec.created`,
`spec.meta_updated`, `spec.draft_created`, `spec.draft_updated`, `spec.revision_submitted`,
`spec.revision_withdrawn`, `spec.revision_approved`, `spec.revision_rejected`,
`spec.archived`, `spec.imported`.

## REST routes (`packages/server`), all under `/api/v1`, JSON, errors as problem+json

| Method     | Path                                                             | Service                                                                              |
| ---------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| GET        | /health, /ready (no prefix, no auth)                             | –                                                                                    |
| GET        | /auth/me                                                         | current user or 401                                                                  |
| GET        | /auth/config (no auth)                                           | `{ oidc: boolean, devLogin: boolean }` – which sign-in methods the login page offers |
| GET        | /auth/login                                                      | OIDC redirect (if configured)                                                        |
| GET        | /auth/callback                                                   | OIDC callback                                                                        |
| POST       | /auth/dev-login `{ email, displayName }`                         | only when DEV_LOGIN                                                                  |
| POST       | /auth/logout                                                     |                                                                                      |
| GET        | /api/v1/openapi.json                                             | generated                                                                            |
| GET        | /api/v1/users                                                    | listUsers                                                                            |
| GET/POST   | /api/v1/projects                                                 | listProjects / createProject                                                         |
| GET/PATCH  | /api/v1/projects/:key                                            | getProject / updateProject (If-Match)                                                |
| GET        | /api/v1/projects/:key/members                                    | listMembers                                                                          |
| PUT/DELETE | /api/v1/projects/:key/members/:userId `{ role }`                 | setMember                                                                            |
| GET/POST   | /api/v1/projects/:key/specs                                      | listSpecs / createSpec                                                               |
| POST       | /api/v1/projects/:key/specs/import (text/markdown body)          | importSpec                                                                           |
| GET/PATCH  | /api/v1/projects/:key/specs/:spec                                | getSpec (`?revision=approved                                                         | latest | <n>`) / updateSpecMeta |
| POST       | /api/v1/projects/:key/specs/:spec/archive                        | archiveSpec                                                                          |
| GET        | /api/v1/projects/:key/specs/:spec/revisions                      | listRevisions                                                                        |
| POST       | /api/v1/projects/:key/specs/:spec/revisions                      | createDraft                                                                          |
| GET/PUT    | /api/v1/projects/:key/specs/:spec/revisions/:n                   | getSpec(revision n) / updateDraft (If-Match)                                         |
| POST       | .../revisions/:n/submit, /withdraw, /approve, /reject (If-Match) | transitions                                                                          |
| GET        | /api/v1/projects/:key/specs/:spec/diff?from=&to=                 | diffRevisions                                                                        |
| GET        | /api/v1/projects/:key/specs/:spec/export?revision=               | exportSpec (text/markdown, Content-Disposition)                                      |

ETag = `"<version>"` of the addressed object (project, spec meta or revision). State-changing
requests from the UI with a session cookie must carry header `X-Requested-With: spechub`.
Pagination: list endpoints return `{ items, nextCursor }` (cursor may be null in phase 1).
