# SpecHub – final report

Final report requested by the brief ("Abschlussbericht"). Scope: SPEC-1 (SpecHub), phases 1–6 of
[`plan.md`](plan.md), plus solo mode (ADR-20) and the traceability UX round
([`ux/traceability-ux.md`](ux/traceability-ux.md)). SPEC-2 (compliance catalogs, phase 7) is
reported in [section 8](#8-phase-7--compliance-catalogs-spec-2).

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

## 3. Decisions

All 20 ADRs are `Accepted` (ADR-1 … ADR-16 on 2026-12-09, ADR-17 … ADR-20 on 2026-12-10 after human
review). ADR-19 still requires a legal check of the ISO skeleton approach before templates ship.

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

## 8. Phase 7 – compliance catalogs (SPEC-2)

Contract and implementation notes: [`contracts/phase7.md`](contracts/phase7.md); task status in
[`plan.md`](plan.md) (T-7.1 … T-7.16 Done). ADR-17 … ADR-19 and ADR-22 … ADR-24 are `Accepted`.

### What was built

| Area            | Content                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalogs        | Workspace-level catalogs (migration 0011) with revisions, draft edits, diff (incl. `altId` renames), comments anchored at catalog/group/control, approval in team or solo mode (override reason), chat decisions and catalog mandates, compliance manager role, agent catalog scopes (`read`/`propose`), search over approved controls.                     |
| Compliance      | Subscriptions per project (migration 0012, pinned revision, selection, upgrade with staleness), applicability (applicable with requirement or project scope, not applicable, deviation), mapping proposals, deviations with owner/deadline, human approval per `deviationApproval`, daily reminder/overdue job, coverage, SoA (CSV, JSON, Markdown, OSCAL). |
| Traceability    | `## Controls` section in context bundles (ADR-22), controls on the requirement trace and control page, staleness when a spec approval changes a mapped requirement.                                                                                                                                                                                         |
| OSCAL           | Pure parse/render module (ADR-24 subset + passthrough), import with preview and key suggestion, export (OSCAL 1.2.3, Markdown) with licence attribution, SoA as OSCAL component definition, update sources with scheduled draft creation.                                                                                                                   |
| Templates       | 21 templates in `packages/core/templates/catalogs/`: EU AI Act, GDPR, NIS 2, CRA (EN/DE), BSIG 2025, BSI Grundschutz++, NIST SP 800-53, CSF 2.0, SSDF, AI RMF, OWASP ASVS, LLM Top 10, Secure Coding Practices, WCAG 2.2, BFSG, BFSGV, BITV 2.0; each with `NOTICE.md`.                                                                                     |
| REST / MCP / UI | REST + OpenAPI for all of the above; MCP tools `list_catalogs`, `list_controls`, `get_control`, `propose_catalog_change`, `propose_mapping`, `request_review` for catalogs (no approve tools, hints for approve-like names); web area "Kataloge", workspace admin (compliance managers, approval settings, agent catalog scopes), project tab "Compliance". |
| Audit / events  | Every catalog, subscription, applicability and deviation write audited (REQ-2.11); domain events `catalog.revision.approved`, `catalog.update_available`, `compliance.deviation_due`, `compliance.deviation_overdue`, `compliance.applicability_proposed`.                                                                                                  |

### Acceptance flow (T-7.16)

`packages/server/test/compliance-acceptance.test.ts`: real app and real MCP server on HTTP
listeners, real Postgres, MCP SDK client with a `propose` token. 8 steps, all passing:

| Step | Check                                                                                                                                                                                    |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Import preview of the BSI Grundschutz++ fixture (160 groups, 1001 controls, suggested key `BSIGSPP…`), import as draft revision 1                                                        |
| 2    | Catalog solo mode: approve blocked (`APPROVAL_BLOCKED`) by an open control comment, approved by the author with an override reason (stored on the approval)                              |
| 3    | Project with an approved spec subscribes to groups `GC.1` and `GC.2`; all controls unmapped                                                                                              |
| 4    | Agent via MCP: `list_controls`, `propose_mapping` (GC.1.1 → REQ-1.1); the control stays unmapped; no accept tool                                                                         |
| 5    | Maintainer accepts the proposal; the task's context bundle (MCP) now contains GC.1.1 in `## Controls` (not before); coverage `covered`                                                   |
| 6    | Deviation on GC.1.2 approved by the project admin; the deviation job with `now` = deadline + 1 day marks it overdue (`compliance.deviation_overdue`, system actor); bundle shows OVERDUE |
| 7    | Coverage: GC.1.2 `deviation_overdue`, counted in `gaps`                                                                                                                                  |
| 8    | SoA export `format=oscal` validates against the OSCAL 1.2.3 component definition schema; applicability and deviation state as props                                                      |

### Tests

- Full `vitest` run from the root (real Postgres 18, includes web unit tests): 931 tests in 62
  files, all green in two consecutive runs on the build box (2026-12-15, after merging main).
- Phase 7 suites: core `catalog-model`, `catalog-oscal`, `catalogs`, `compliance`,
  `compliance-model`, `oscal`, `catalog-templates-a11y`; server `catalogs`, `catalog-oscal`,
  `compliance`, `compliance-acceptance`; MCP `mcp.test.ts` (catalog and project compliance
  tools over HTTP); web `catalogs`, `catalog-io`, `compliance`.
- `tsc -b`, `prettier --check`, `eslint` (0 errors, 3 pre-existing warnings in the web UI): clean.
- The flaky staleness test (`compliance.test.ts`) was not reproducible (2 full runs, 4 and 8
  concurrent runs); its likely cause – overrunning hooks writing into the next test's audit
  window – is fixed in the test helpers (contract notes, "phase 7 wrap-up").

### Deviations from the contract

- Templates live in `packages/core/templates/catalogs/` (not at the repository root) so the image
  ships them; the template set is larger than the three named in T-7.11 (see plan footnote).
- `approveDeviation` has no `override` option (there is no gate to override); applicability
  `scope` is also allowed for deviations; `ControlCoverageStatus` is the contract's
  `CoverageStatus` (name taken by phase 4). Details in the contract notes.
- Import key suggestion: template key (same OSCAL uuid or title), else a known standard named in
  the title, else an acronym of the title (instead of the first title word).
- The deviation job's advisory lock key changed from 7461002 (shared with the workspace
  bootstrap lock) to 7461004.

### Open questions (need a human)

- **ISO skeletons** (ADR-19): blocked until the legal check of the skeleton approach is done.
- **NIST AI 600-1**: skipped, NIST publishes it as PDF only. Build a template by hand from the
  PDF, or wait for an OSCAL/CPRT edition?
- **Licences of shipped templates**: BSI and OWASP content is CC BY-SA 4.0, WCAG under the W3C
  Document License; the attribution is shipped and exported, but whether SpecHub's distribution
  of the templates meets the share-alike terms was not reviewed legally.
- Not verified: the fresh-compose e2e suite (`test/e2e`) has no compliance steps yet (the UI was
  checked with web unit tests and screenshots, the flow with the in-process acceptance test);
  update sources were not run on a schedule against the real BSI/NIST repositories.
