# Plan – SpecHub (SPEC-1, revision 1)

Status values: `Todo`, `In Progress`, `Blocked`, `In Review`, `Done`.
Project tracking mirror: PM tool project `SPEC` (see ADR-14).

Approach: build the `core` service layer first and expose each feature through REST and
MCP from the same services; every phase ends with green unit + integration tests on the
build box/CI.

## Phase 0 – Spec, decisions, plan

| Task  | Title                                                   | Requirements | Status |
| ----- | ------------------------------------------------------- | ------------ | ------ |
| T-0.1 | Derive SPEC-1 from the brief                            | all          | Done   |
| T-0.2 | Record open decisions and assumptions as ADR-1 … ADR-16 | all          | Done   |
| T-0.3 | This plan                                               | all          | Done   |

## Phase 1 – Skeleton, data model, login, projects, specs with revisions, Markdown

| Task   | Title                                                                                                                                      | Requirements                 | Depends on   | Status |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- | ------------ | ------ |
| T-1.1  | pnpm workspace, TS config, lint, Vitest, Dockerfile, compose with Postgres                                                                 | REQ-1.25                     | –            | Done   |
| T-1.2  | Config from env (zod), JSON logging with redaction, health/readiness                                                                       | REQ-1.25                     | T-1.1        | Done   |
| T-1.3  | Migrations: workspaces, users, sessions, projects, members, specs, revisions, requirements, criteria, counters, audit_log                  | REQ-1.1–1.5, REQ-1.18        | T-1.1        | Done   |
| T-1.4  | Actor model, permission matrix, error model (problem+json, codes, hints)                                                                   | REQ-1.14, REQ-1.16, REQ-1.19 | T-1.3        | Done   |
| T-1.5  | Auth: OIDC (openid-client, PKCE), sessions, guarded dev login                                                                              | REQ-1.16                     | T-1.4        | Done   |
| T-1.6  | Project service + REST (create/list/get, members, roles)                                                                                   | REQ-1.1, REQ-1.16            | T-1.4        | Done   |
| T-1.7  | Spec service: create, drafts, edit sections/requirements/criteria, revisions, statuses, archive, stable IDs                                | REQ-1.2–1.5                  | T-1.6        | Done   |
| T-1.8  | Revision diff (sections, requirements, criteria)                                                                                           | REQ-1.6                      | T-1.7        | Done   |
| T-1.9  | Markdown format: parser + canonical renderer for specs and ADRs, round-trip tests over `docs/`                                             | REQ-1.22                     | T-1.1        | Done   |
| T-1.10 | Spec export/import service + REST                                                                                                          | REQ-1.22                     | T-1.7, T-1.9 | Done   |
| T-1.11 | Web UI shell: login, projects, spec list/detail, draft editor with preview, revision list, diff view, i18n catalogue, dark mode, shortcuts | REQ-1.26, REQ-1.2, REQ-1.6   | T-1.6, T-1.7 | Done   |
| T-1.12 | Audit entries for all phase-1 writes (withAudit helper)                                                                                    | REQ-1.18                     | T-1.3        | Done   |

## Phase 2 – Decisions, links, traceability, search

| Task  | Title                                                                    | Requirements     | Status |
| ----- | ------------------------------------------------------------------------ | ---------------- | ------ |
| T-2.1 | Decision service (ADR lifecycle, options, supersede, origin) + REST + UI | REQ-1.7, REQ-1.8 | Done   |
| T-2.2 | Links decision ↔ spec/requirement, scope; bidirectional navigation       | REQ-1.8          | Done   |
| T-2.3 | ADR Markdown export/import                                               | REQ-1.22         | Done   |
| T-2.4 | Full-text search (tsvector, GIN) over specs, criteria, decisions, tasks  | REQ-1.23         | Done   |
| T-2.5 | External references on specs (and tasks in phase 4)                      | REQ-1.24         | Done   |

## Phase 3 – Review and approval, questions, audit log

| Task  | Title                                                                                  | Requirements       | Status |
| ----- | -------------------------------------------------------------------------------------- | ------------------ | ------ |
| T-3.1 | Review requests with named reviewers, approvals, project approval settings             | REQ-1.13, REQ-1.14 | Done   |
| T-3.2 | Anchored comments with replies and resolve                                             | REQ-1.13           | Done   |
| T-3.3 | Approval gate (open comments, blocking questions, author rule, base check, human-only) | REQ-1.5, REQ-1.14  | Done   |
| T-3.4 | Questions (open/answered, blocking), answer → ADR draft / change proposal              | REQ-1.15           | Done   |
| T-3.5 | Audit log UI per object, project filter, CSV/JSON export, hash-chain verify            | REQ-1.18           | Done   |

## Phase 4 – Plans, tasks, stale marking, coverage

| Task  | Title                                                                                 | Requirements | Status |
| ----- | ------------------------------------------------------------------------------------- | ------------ | ------ |
| T-4.1 | Plan service bound to approved revision                                               | REQ-1.9      | Done   |
| T-4.2 | Tasks: links to REQ/AC, dependencies (cycle check), status, assignee, evidence, notes | REQ-1.10     | Done   |
| T-4.3 | Stale marking on approval + rebase flow                                               | REQ-1.11     | Done   |
| T-4.4 | Coverage view                                                                         | REQ-1.12     | Done   |

## Phase 5 – Agents, REST complete, OpenAPI, MCP, context bundle

| Task  | Title                                                      | Requirements | Status |
| ----- | ---------------------------------------------------------- | ------------ | ------ |
| T-5.1 | Agent identities, tokens (hash, expiry, revoke), scopes    | REQ-1.17     | Done   |
| T-5.2 | REST completeness check against UI features, OpenAPI test  | REQ-1.19     | Done   |
| T-5.3 | Verify MCP SDK line and transport/auth docs; update ADR-11 | REQ-1.20     | Done   |
| T-5.4 | MCP server with all tools, descriptions, error hints       | REQ-1.20     | Done   |
| T-5.5 | Context bundle (service, REST, MCP, UI copy button)        | REQ-1.21     | Done   |

## Phase 6 – Webhooks, operations, sample data, hardening

| Task  | Title                                                                           | Requirements       | Status |
| ----- | ------------------------------------------------------------------------------- | ------------------ | ------ |
| T-6.1 | Outbox, signed webhooks with retry, delivery log; adapter interface             | REQ-1.24           | Done   |
| T-6.2 | Operations documentation (config, OIDC/Entra, backup, roles)                    | REQ-1.25           | Done   |
| T-6.3 | Sample data: import `docs/specs` and `docs/decisions` on first start            | REQ-1.22, REQ-1.25 | Done   |
| T-6.4 | Hardening: rate limits, security headers, log redaction tests, dependency audit | REQ-1.25           | Done   |
| T-6.5 | Automated acceptance test (9 steps) on fresh `docker compose up`                | REQ-1.27           | Done   |
| T-6.6 | Final report                                                                    | –                  | Done   |

## Phase 7 – Compliance catalogs (SPEC-2, after SPEC-1 acceptance)

Contract: `docs/contracts/phase7.md`. Prerequisite: ADR-22, ADR-23 and ADR-24 accepted,
migration 0008 (chat decisions) merged.

| Task   | Title                                                                                                                | Requirements                        | Depends on            | Status |
| ------ | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | --------------------- | ------ |
| T-7.1  | Migration 0011, workspace roles and settings, catalog model, revisions, edits, diff, comments on catalog revisions   | REQ-2.1, REQ-2.2                    | –                     | Done   |
| T-7.2  | Catalog approval: team/solo with override, chat decisions and catalog mandates, agent catalog scopes                 | REQ-2.2, REQ-2.14, REQ-2.15         | T-7.1                 | Done   |
| T-7.3  | Migration 0012, subscriptions, applicability (scope, requirement mapping), mapping proposals, bidirectional trace    | REQ-2.3, REQ-2.4, REQ-2.12          | T-7.1                 | Done   |
| T-7.4  | Deviations: fields, human approval, daily reminder/overdue job, events                                               | REQ-2.13, REQ-2.15                  | T-7.3                 | Done   |
| T-7.5  | Staleness on subscription upgrade and on spec approvals that change mapped requirements                              | REQ-2.6                             | T-7.3                 | Done   |
| T-7.6  | Compliance coverage view, statement of applicability (CSV, JSON, Markdown)                                           | REQ-2.5, REQ-2.13                   | T-7.4                 | Done   |
| T-7.7  | Context bundle section `## Controls` (mapped and project-wide), requirement trace, search                            | REQ-2.10, REQ-2.12                  | T-7.3                 | Done   |
| T-7.8  | OSCAL module: parse/render catalog (subset + passthrough, ADR-24), NIST and BSI fixtures, schema validation          | REQ-2.7                             | –                     | Done   |
| T-7.9  | OSCAL import/export wiring, SoA as OSCAL component definition                                                        | REQ-2.7, REQ-2.17                   | T-7.1, T-7.6, T-7.8   | Done   |
| T-7.10 | Update sources and scheduled draft creation                                                                          | REQ-2.8                             | T-7.9                 | Done   |
| T-7.11 | Templates: EU AI Act, BSI Grundschutz++, NIST SP 800-53 (decided 2026-12-15, SpecHub ADR-29); ISO after legal check¹ | REQ-2.9                             | T-7.9                 | Done   |
| T-7.12 | REST routes for catalogs and compliance, OpenAPI schemas                                                             | REQ-2.10, REQ-2.16                  | T-7.2, T-7.6          | Done   |
| T-7.13 | MCP tools `list_controls`, `get_control`, `propose_catalog_change`, `propose_mapping`                                | REQ-2.16                            | T-7.2, T-7.3          | Done   |
| T-7.14 | Web UI: catalog area, workspace admin, project tab "Compliance"                                                      | REQ-2.2–REQ-2.6, REQ-2.13, REQ-2.14 | T-7.12                | Done   |
| T-7.15 | Audit coverage for catalogs, subscriptions, applicability and deviations                                             | REQ-2.11                            | T-7.1–T-7.4           | Done   |
| T-7.16 | Compliance acceptance flow test                                                                                      | all of SPEC-2                       | T-7.9, T-7.13, T-7.14 | Done   |

¹ T-7.11 shipped 21 templates (EU AI Act, GDPR, NIS 2, CRA in EN/DE; BSIG 2025; BSI Grundschutz++;
NIST SP 800-53, CSF 2.0, SSDF, AI RMF; OWASP ASVS, LLM Top 10, Secure Coding Practices; WCAG 2.2,
BFSG, BFSGV, BITV 2.0). ISO skeletons stay blocked by the legal check (ADR-19); NIST AI 600-1
was skipped because NIST publishes it as PDF only (no machine-readable source).
