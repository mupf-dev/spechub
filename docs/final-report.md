# SpecHub – final report

Final report requested by the brief ("Abschlussbericht"). Scope: SPEC-1 (SpecHub), phases 1–6 of
[`plan.md`](plan.md), plus solo mode (ADR-20) and the traceability UX round
([`ux/traceability-ux.md`](ux/traceability-ux.md)). SPEC-2 (compliance catalogs) is specified but
not implemented (phase 7).

## 1. What is implemented

| Phase | Content                                                                                                                                                                                                                                                                                                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | npm workspaces (`core`, `server`, `mcp`, `web`), Postgres migrations, config/logging/health, OIDC login (Entra ID compatible) + guarded dev login, sessions, projects and members, specs with revisions (draft → in review → approved → superseded), stable REQ/AC IDs, revision diff, canonical Markdown format with byte-exact import/export (ADR-1). |
| 2     | Decisions (ADR lifecycle, options, supersede, origin), links decision ↔ spec/requirement, project-wide scope, traceability views, full-text search, external references.                                                                                                                                                                                |
| 3     | Review requests with named reviewers, anchored comment threads, approval gate (open comments, blocking questions, author rule, human-only), questions with follow-ups, audit log with hash chain, filters, CSV/JSON export, verify.                                                                                                                     |
| 4     | Plans bound to an approved revision, tasks (REQ/AC links, dependencies with cycle check, status, assignee, evidence, notes), stale marking on approval + rebase, coverage view.                                                                                                                                                                         |
| 5     | Agent identities with hashed, expiring, revocable tokens and project scopes (`read`/`propose`), complete REST API with OpenAPI, MCP server (Streamable HTTP, bearer token, no approve/accept tools), context bundle (REST, MCP, UI copy button).                                                                                                        |
| 6     | Event outbox, signed webhooks with retry, delivery log and SSRF protection, adapter interface (no concrete adapters), operations documentation ([`operations.md`](operations.md)), sample data seed, hardening (security headers, rate limits, body limits, log redaction).                                                                             |
| Solo  | Project approval mode `solo` (ADR-20): one approval suffices, the author may approve their own revisions and accept own decisions; open points do not block but need a recorded override reason (stored with the approval, audited). Agents never get these rights.                                                                                     |
| UX    | Traceability round P1.1–P1.8 + backend additions B1–B5: RefChips with peek cards, unified "Verknüpfungen" panel, link strip per requirement, decision page "Betrifft", consistent scope/status rules, explicit removed/stale states, key search, keyboard flow (`j`/`J`/`l`).                                                                           |

## 2. Acceptance flow – what was actually executed

The brief's acceptance flow (steps 1–9) was executed in three ways.

**a) In-process integration test** – `packages/server/test/acceptance.test.ts`: real Fastify app
and real MCP server on HTTP listeners, real Postgres, MCP SDK client with a `propose` token.
9 tests, all passing (part of the regular `vitest` run, see section 4).

**b) Fresh `docker compose up` (T-6.5)** – `scripts/e2e-compose.sh` (`npm run test:e2e` +
Playwright UI smoke), run on the build box on 2026-12-09 and wired into CI as job `e2e`. The script
removes any previous stack (`docker compose down -v`, own project name and image tag), runs
`docker compose up -d --build --wait`, runs the tests against the published ports, keeps the
compose logs on failure and removes everything afterwards. Humans use REST with dev-login sessions
and the CSRF header; the agent uses the official MCP client (`@modelcontextprotocol/client`)
against the MCP container with a `propose` token created via REST.

| Step | Check (`test/e2e/acceptance.e2e.ts`)                                                                                                                                                                             | Result |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 1    | Project + spec with 3 requirements and criteria (REQ-1.1–1.3), submitted, review requested                                                                                                                       | Pass   |
| 2    | Second human comments; approval blocked (`APPROVAL_BLOCKED`) until resolved; author approve → `403 FORBIDDEN`; second human approves                                                                             | Pass   |
| 3    | Plan with 2 tasks; coverage: REQ-1.1/1.2 covered, REQ-1.3 uncovered                                                                                                                                              | Pass   |
| 4    | Agent via MCP: context bundle, claim, propose decision, ask question, add evidence, task → `in_review`                                                                                                           | Pass   |
| 5    | No approve/accept MCP tool, calling one fails; `request_review` is offered and used; REST approve/accept with the agent token → `403 HUMAN_APPROVAL_REQUIRED`, hints name review/human approval; nothing changed | Pass   |
| 6    | Human accepts ADR-1; it then appears in the context bundle (not before)                                                                                                                                          | Pass   |
| 7    | Revision 2 (changed REQ-1.1) approved: TASK-1 stale with before/after, TASK-2 not stale, diff shows exactly REQ-1.1, `get_spec` returns r2, bundle shows STALE                                                   | Pass   |
| 8    | 21 audit actions with the exact actor (human id/name, or agent id + token id), order of core steps, no agent approve/accept entries; CSV export contains the token id; workspace hash chain verifies (`ok`)      | Pass   |
| 9    | Spec (r2) and ADR exported, imported into an empty project, re-export byte-identical                                                                                                                             | Pass   |

Additionally on the same fresh stack: the sample data seed (see section 5) exports byte-identically
to the repository files (1 test, pass).

**UI smoke** (`test/e2e/ui-smoke.mjs`, `mcr.microsoft.com/playwright:v1.65.2-noble`, Chromium,
German UI): login via the dev-login form, open a spec from the project page, open the
"Verknüpfungen" panel of REQ-1.1 (lists TASK-1), coverage tab shows REQ-1.2 as "nicht abgedeckt"
and REQ-1.1 as covered, audit page lists entries. 6 checks, all passing.

Result of the run: 10/10 e2e tests and 6/6 UI checks passed on the first complete run; no tool
fix was needed. (The first UI attempt failed in the harness only: Chromium upgrades plain-http
requests to non-localhost host names to https; the browser now runs in the app container's
network namespace and reaches the UI as `http://localhost:3000`.)

**c) Scripted checks against an internet-facing test instance** (behind a reverse proxy with basic
auth; run with curl from outside, results not stored in this repository):

- Approval flow with two dev-login users: author approval rejected, approval blocked by an open
  comment, approved after resolving it; audit lists all 7 steps with the right person.
- Solo mode: approval with an open own comment rejected with `APPROVAL_BLOCKED` without a reason,
  approved with an override reason (`approvedWithOverride: true`).
- Plans/coverage: plan and task created, coverage reported 1 of 3 requirements covered.
- MCP from outside: 401 without token; with a `propose` token 15 tools listed and
  `get_context_bundle` returned the bundle (MCP protocol version 2025-06-18; a hand-made request
  with the 2026-07-28 header but without the required `_meta` envelope was rejected by the SDK, as
  the spec demands). The test token was revoked afterwards.
- Webhooks: a private target address was rejected (`VALIDATION_FAILED`); security headers (CSP,
  HSTS) present.

## 3. Decisions still `Proposed`

| ADR    | Title                                                                          | Waiting for                                   |
| ------ | ------------------------------------------------------------------------------ | --------------------------------------------- |
| ADR-17 | Compliance catalogs live at workspace level and are subscribed by projects     | decision before phase 7                       |
| ADR-18 | OSCAL as exchange format for catalogs and applicability                        | decision before phase 7                       |
| ADR-19 | Ship only redistributable catalog content, skeletons for copyrighted standards | decision before phase 7 (legal check for ISO) |
| ADR-20 | Solo mode – self-approval with recorded override                               | product decision (implemented, opt-in)        |

ADR-1 … ADR-16 are `Accepted`.

## 4. Test numbers

- Unit + integration (`vitest` from the root, real Postgres 18): 586 tests in 36 files, all green
  (includes the 9-step in-process acceptance test).
- Web UI unit tests (`packages/web`, own Vitest config): 101 tests in 9 files, all green.
- Fresh-compose e2e: 10 tests + 6 UI checks, all green.
- `prettier --check`, `eslint` (0 errors), `tsc -b` (incl. `test/e2e`): clean.

## 5. Sample data import (brief, "Arbeitsweise" step 5)

On first start (`SEED_SAMPLE_DATA=true`) the server imports `docs/specs/` and `docs/decisions/`
into project `SPECHUB`: **2 specs** (SPEC-1 with 28 requirements / 50 acceptance criteria, SPEC-2
with 11 requirements / 12 criteria) and **20 decisions** (ADR-1 … ADR-20). The import is lossless:

- `packages/core/test/markdown-roundtrip.test.ts` and `decisions-markdown.test.ts`: every file in
  `docs/specs` and `docs/decisions` parses and re-renders byte-identically, and import into an
  empty project followed by export is byte-identical.
- `packages/server/test/seed.test.ts`: the seed imports 2 specs and 20 decisions without a single
  failed import; SPEC-2 trace links ADR-17/18/19.
- Fresh-compose e2e: on the started container, every seeded spec and decision exported via REST is
  byte-identical to its repository file (2 + 20 files).

## 6. Deliberately left open

- **SPEC-2 compliance catalogs** (phase 7, T-7.1 … T-7.9) – specified, ADR-17 … 19 proposed, not
  implemented.
- **OAuth for MCP**: the MCP server accepts static bearer tokens only; no OAuth authorization
  server or protected-resource metadata (ADR-11). OAuth-only clients need a static header.
- **Concrete integration adapters** (Azure DevOps, GitHub, Jira): only the adapter interface and
  delivery bookkeeping exist (ADR-12).
- **Distributed rate limits**: limits are in memory per instance; with several app instances the
  effective limit multiplies (operations.md).
- **Traceability UX P2/P3**: traceability matrix, linking a decision from the requirement, creating
  a task from the requirement, keys in Markdown prose as chips, breadcrumbs with titles (P2);
  relationship graph, decision ↔ criterion links, impact preview before supersede/reject, signed
  matrix export, cross-project views, bulk relinking, saved filters (P3).
- **Smaller UI gaps**: criteria counts per affected requirement on the decision trace are not
  shown; search hits carry no ADR/TASK status.
- **Single workspace** per installation (ADR-10).

## 7. Not verified

- **Real Entra ID login**: the OIDC flow is tested against a local test issuer only; a login with
  a real Microsoft Entra ID tenant was not performed.
- **Accessibility**: keyboard flow and ARIA roles are implemented and partly tested; WCAG colour
  contrast was not measured and no screen-reader test was done.
- **Claude Code as MCP client**: tested with the official MCP SDK client (in-process and against
  the compose stack); a human connecting Claude Code end-to-end and working a task was not done.
- **CI job `e2e`**: added to `.forgejo/workflows/ci.yml` but not yet run in CI; the script was run
  directly on the build box. The CI path (job container joins the compose network) is untested.
- **Load and multi-instance operation**, backup/restore procedure and upgrade migrations across
  versions were not exercised.
- **Checks against the test instance (section 2c)** are scripted curl runs whose output is not stored in the repository.
