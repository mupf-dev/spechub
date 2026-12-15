---
id: SPEC-1
title: SpecHub – spec-driven development hub
revision: 1
status: Draft
owner: mupf-dev
tags: [product, core]
based_on: null
approved_at: null
approved_by: []
---

# SPEC-1: SpecHub – spec-driven development hub

## Context and Problem

In agentic software development, requirements and decisions are scattered across chats,
tickets and people's heads. Agents therefore work with outdated or incomplete context, and
nobody can later reconstruct why something was built the way it was.

SpecHub is a self-hosted web application that is the binding source for specs, architecture
and implementation decisions (ADRs), implementation plans and tasks. It serves this content
equally to humans (web UI) and AI agents (MCP server and REST API). It guarantees that an
agent always receives exactly the approved state of a spec together with the related
decisions, and that every change is attributable to a human or an agent.

Users frequently work for regulated customers (critical infrastructure, financial sector).
Traceability, human approval and a complete change log are core requirements.

Guiding principles:

1. Approved means immutable. Changes create a new revision that goes through review again.
2. Agents propose, humans approve. Enforced server-side.
3. Everything is traceable in both directions: requirement → acceptance criterion → task →
   evidence, and decision ↔ affected requirements.
4. Markdown is the content format; specs and decisions round-trip losslessly as Markdown
   files with YAML front matter.
5. One domain logic, three entry points: web UI, REST API and MCP share one service layer.

## Goals

- One binding, versioned source for specs, ADRs, plans and tasks per project.
- Agents get a complete, approved working context with a single call.
- Every write is attributable and auditable; approvals are human-only.
- Bidirectional traceability and coverage visibility.
- Lossless Markdown export/import as the foundation for a later Git sync.
- Runs self-hosted with `docker compose up`.

## Non-Goals

- No integrations with external systems (Azure DevOps, GitHub, Jira) in this version; only
  the extension points (external references, webhooks, adapter interface).
- No Git synchronisation in this version.
- No agent scope with approval rights, ever.
- No real-time collaborative editing of the same draft.
- No hosted multi-tenant SaaS operation.

## Requirements

### REQ-1.1 [Must]

The system organises content as workspace → project → specs, decisions and plans. A
project has a short key (e.g. `SPECHUB`) that is unique within the workspace.

#### AC-1.1.1

Given a workspace, when a user with permission creates a project with a key that already
exists in the workspace, then the request is rejected with a validation error naming the key.

#### AC-1.1.2

Given a project, when its specs, decisions and plans are listed, then only objects of that
project are returned.

### REQ-1.2 [Must]

A spec has a stable per-project ID (`SPEC-<n>`), title, owner and tags. Its content consists
of fixed sections: context and problem, goals, non-goals, requirements, acceptance criteria,
constraints (technical, regulatory) and open questions. IDs are never reused.

#### AC-1.2.1

Given a project with specs SPEC-1 and SPEC-2 where SPEC-2 was archived, when a new spec is
created, then it receives SPEC-3.

#### AC-1.2.2

Given a spec, when it is displayed, then all seven sections are shown in fixed order, empty
sections included.

### REQ-1.3 [Must]

Requirements are individual objects with a stable ID `REQ-<spec>.<n>`, a priority
(Must/Should/Could) and Markdown text. The ID of a requirement stays the same across
revisions and is never reused within a spec.

#### AC-1.3.1

Given SPEC-12 revision 1 with REQ-12.1 to REQ-12.3, when revision 2 deletes REQ-12.3 and adds
a requirement, then the new requirement is REQ-12.4.

#### AC-1.3.2

Given a requirement whose text changes in a new revision, then it keeps its ID.

### REQ-1.4 [Must]

Acceptance criteria are individual objects with ID `AC-<spec>.<req>.<n>`, belong to exactly
one requirement and contain Markdown text. Given/When/Then is recommended, not enforced.

#### AC-1.4.1

Given an acceptance criterion, when it is saved without a parent requirement, then it is
rejected.

#### AC-1.4.2

Given an acceptance criterion text without Given/When/Then, when it is saved, then it is
accepted and the UI shows a non-blocking hint.

### REQ-1.5 [Must]

Every spec has numbered revisions. Revision statuses: `Draft` → `In Review` → `Approved` →
`Superseded`, plus `Rejected`; the spec itself can be `Archived`. An approved revision is
never modified; any change creates a new revision based on an approved one.

#### AC-1.5.1

Given an approved revision, when any client (UI, REST, MCP) tries to change its content,
then the change is rejected and the error explains how to create a new revision.

#### AC-1.5.2

Given revision 2 is approved while revision 1 is approved, then revision 1 becomes
`Superseded` in the same transaction.

#### AC-1.5.3

Given a draft revision whose base is no longer the latest approved revision, when approval
is attempted, then it is rejected with the hint to create a new draft from the latest
approved revision.

### REQ-1.6 [Must]

The system shows a diff between any two revisions of a spec, at the level of sections and
of individual requirements and acceptance criteria (added, removed, changed, unchanged).

#### AC-1.6.1

Given revisions 1 and 2 where REQ-1.2 text changed and AC-1.3.2 was added, when the diff is
requested, then REQ-1.2 is reported as changed with old and new text and AC-1.3.2 as added.

### REQ-1.7 [Must]

Decisions (ADRs) have a sequential per-project number (`ADR-<n>`), title, status
`Proposed` → `Accepted` | `Rejected`, later `Superseded` with a reference to the superseding
decision. Fields: context, considered options with pros and cons, decision, consequences,
decider, date.

#### AC-1.7.1

Given an accepted ADR-3, when ADR-9 is accepted and declared as superseding ADR-3, then ADR-3
is `Superseded` with a link to ADR-9 and ADR-9 links back.

#### AC-1.7.2

Given a rejected ADR, when someone tries to accept it, then the transition is rejected.

### REQ-1.8 [Must]

Decisions link to specs and individual requirements and have a scope: project-wide or
spec-specific. Their origin is recorded: proposed by a human or an agent; for agents also
the task in which the decision arose.

#### AC-1.8.1

Given an agent proposes a decision while working on a task, then the decision shows the
agent identity and the task as origin.

#### AC-1.8.2

Given a requirement, when it is displayed, then all decisions linked to it are listed, and
vice versa.

### REQ-1.9 [Must]

A plan belongs to exactly one approved spec revision and contains a short implementation
approach plus tasks.

#### AC-1.9.1

Given a spec revision in status `Draft`, when a plan is created for it, then it is rejected.

### REQ-1.10 [Must]

A task has title, description, linked requirements and acceptance criteria, dependencies on
other tasks of the same plan, status (`Todo`, `In Progress`, `Blocked`, `In Review`,
`Done`), assignee (human or agent), evidence (URL plus type: PR, commit, test run, other)
and assignee notes.

#### AC-1.10.1

Given task A depends on task B, when a dependency from B to A is added, then it is rejected
as a cycle.

#### AC-1.10.2

Given a task, when evidence with an invalid URL is added, then it is rejected.

### REQ-1.11 [Must]

When a new spec revision is approved, the system marks the plan and every task whose linked
requirements or acceptance criteria changed or were removed as stale, and shows what changed.

#### AC-1.11.1

Given a task linked to REQ-1.2 and a new approved revision that changes REQ-1.2, then the
task is marked stale and shows the requirement diff.

#### AC-1.11.2

Given a task linked only to unchanged requirements, then it is not marked stale, but the
plan is marked stale.

### REQ-1.12 [Must]

A coverage view shows per approved revision which requirements and acceptance criteria are
not covered by any task, which are covered, and which are done and backed by evidence.

#### AC-1.12.1

Given three requirements of which two are linked to tasks, then the third is shown as
uncovered.

### REQ-1.13 [Must]

Reviews: a review request on a spec revision names reviewers. Comments are anchored at a
section, a requirement or an acceptance criterion, can be answered and resolved.

#### AC-1.13.1

Given a comment anchored at REQ-1.2, when the revision is displayed, then the comment
appears at REQ-1.2.

### REQ-1.14 [Must]

Approval rules are configurable per project: number of required approvals and whether the
author may approve. Default: one approval, not by the author. Approval is only possible if
no comment is unresolved and no blocking question is open. Only humans with role Maintainer
or Admin can approve.

#### AC-1.14.1

Given default settings, when the author approves their own revision, then it is rejected.

#### AC-1.14.2

Given an unresolved comment, when a maintainer approves, then it is rejected naming the
comment.

#### AC-1.14.3

Given an agent token, when approval is attempted via REST or MCP, then it is rejected with
the hint to request a review instead.

### REQ-1.15 [Must]

Humans and agents can ask questions on a spec or task. A question is open or answered,
optionally blocking; the answer is stored permanently at the spec. From an answer a user
can create an ADR draft or a spec change proposal with one action.

#### AC-1.15.1

Given an answered question, when "create ADR draft" is used, then a `Proposed` ADR with the
question and answer as context is created and linked to the question.

### REQ-1.16 [Must]

Humans sign in via generic OIDC (target: Microsoft Entra ID). Roles per project: Admin,
Maintainer (may approve), Contributor, Reader. A development login can be enabled by
environment variable and cannot be enabled in production configuration.

#### AC-1.16.1

Given production configuration with the dev login enabled, when the application starts,
then it refuses to start with an explanatory error.

#### AC-1.16.2

Given a Reader, when they try to edit a draft, then it is rejected.

### REQ-1.17 [Must]

Agents are separate identities with API tokens, per project with scope `read` or
`propose` (proposals, questions, task work). No agent scope grants approval rights. Tokens
are stored hashed only, expire and can be revoked individually.

#### AC-1.17.1

Given a revoked or expired token, when it is used, then the request is rejected with 401.

#### AC-1.17.2

Given the token table, then no plaintext token is stored.

#### AC-1.17.3

Given a `read` token, when it tries to claim a task, then it is rejected with 403 naming the
required scope.

### REQ-1.18 [Must]

An immutable audit log records every write: actor (human or agent, for agents the token),
action, timestamp, before and after. It is viewable per object in the UI and filterable and
exportable (CSV, JSON) per project.

#### AC-1.18.1

Given any write via UI, REST or MCP, then exactly one audit entry with actor and
before/after is written in the same transaction.

#### AC-1.18.2

Given an audit entry, when an UPDATE or DELETE is attempted on the audit table, then the
database rejects it.

### REQ-1.19 [Must]

A versioned REST API under `/api/v1` covers the full UI functionality, with an OpenAPI
description generated from code at a fixed URL, a uniform error format, pagination and
optimistic locking (ETag / version field) on writes.

#### AC-1.19.1

Given a write with a stale `If-Match`, then the response is 412 with the uniform error
format.

#### AC-1.19.2

Given `/api/v1/openapi.json`, then it describes every `/api/v1` route.

### REQ-1.20 [Must]

A remote MCP server over Streamable HTTP authenticates with the same agent token and offers
workflow-oriented tools, at least: `list_projects`, `search`, `get_spec`, `list_decisions`,
`get_decision`, `get_context_bundle`, `list_tasks`, `claim_task`, `update_task`,
`add_task_evidence`, `propose_decision`, `propose_spec_change`, `ask_question`,
`list_open_questions`. Every tool description states when to use it and what it does not
do; errors tell the agent what to do instead.

#### AC-1.20.1

Given `get_spec` without parameters, then the latest approved revision is returned; drafts
only with an explicit parameter and clearly marked as not approved.

#### AC-1.20.2

Given `propose_spec_change`, then a draft revision is created and no approved revision is
changed.

### REQ-1.21 [Must]

`get_context_bundle` returns for a task or a spec a single Markdown document usable without
further calls: task with linked requirements and acceptance criteria verbatim, relevant
sections of the approved revision (context, non-goals, constraints), all accepted decisions
related to these requirements plus project-wide decisions, related answered questions, and
a header with spec ID, revision, approval date and a stale warning if applicable. The same
bundle is available in the UI ("copy context for agents") and via REST.

#### AC-1.21.1

Given a stale task, then the bundle header contains a stale warning.

#### AC-1.21.2

Given a decision is accepted, then the next bundle for a related task contains it.

### REQ-1.22 [Must]

Specs and decisions can be exported as Markdown files with YAML front matter and imported
again without loss.

#### AC-1.22.1

Given an exported spec and decision, when imported into an empty project and exported again,
then the files are identical apart from project-specific fields documented in the format.

### REQ-1.23 [Should]

Full-text search across specs, decisions and tasks using PostgreSQL built-in features.

#### AC-1.23.1

Given a word that only occurs in an acceptance criterion, then the search finds the spec.

### REQ-1.24 [Must]

Preparation for integrations: external references (system, type, URL, external ID) on specs
and tasks; signed outgoing webhooks per project for domain events (spec approved, decision
accepted, task status changed); a documented adapter interface without half-finished
adapters.

#### AC-1.24.1

Given a configured webhook, when a spec is approved, then a POST with an HMAC signature
header is delivered and retried on failure.

### REQ-1.25 [Must]

Operations: `docker compose up` starts app, MCP server and database with sample data.
Configuration via environment variables only, no secrets in the repository. Health and
readiness endpoints, structured JSON logs without spec content or tokens.

#### AC-1.25.1

Given a fresh checkout, when `docker compose up` runs, then the UI, REST API and MCP server
are reachable and sample data is present.

#### AC-1.25.2

Given any request containing a token, then no log line contains the token.

### REQ-1.26 [Must]

UI: German, prepared for further languages; factual, dense, keyboard-operable, light and
dark mode; Markdown editor with preview.

#### AC-1.26.1

Given the UI, then all user-facing strings come from a translation catalogue.

### REQ-1.27 [Must]

The end-to-end acceptance flow defined in `docs/brief.md` (section "Tests und Abnahme",
steps 1–9) runs on a fresh installation.

#### AC-1.27.1

Given a fresh installation, when the automated acceptance test runs, then all nine steps
pass.

### REQ-1.28 [Must]

A project can be run by a single person (solo mode). A project admin can enable it per
project: the author may approve their own revisions and accept their own decisions, one
approval suffices, and unresolved comments or open blocking questions do not block an
approval but require an explicit override with a reason. The override and its reason are
recorded in the audit log and shown on the revision. Agents never get these rights. The
default remains team mode.

#### AC-1.28.1

Given solo mode and an unresolved comment by the author, when the author approves their own
revision with an override reason, then the revision is approved and the audit entry contains
the override and the reason.

#### AC-1.28.2

Given solo mode, when the override is requested without a reason, then the approval is
rejected with a hint to give a reason or resolve the comments.

#### AC-1.28.3

Given solo mode, when an agent tries to approve or accept, then it is rejected with
`HUMAN_APPROVAL_REQUIRED`.

### REQ-1.29 [Must]

Decisions a human takes in a conversation with an agent (approve a revision, accept or reject a
decision, resolve a review) can be recorded in SpecHub by that agent and stay attributable to the
human. Two modes per project: `confirm` (default for team mode) records them as pending chat
decisions that take effect only after the human confirms them, individually or in a batch; and
`delegation` (available in solo mode) lets a human grant an agent a time-limited, revocable,
per-project mandate so the recorded decision takes effect immediately. Every recorded decision
stores the human, the agent and token that recorded it, the quoted statement and the time, and is
shown as "im Chat entschieden". Projects can disable both (`off`).

#### AC-1.29.1

Given mode `confirm`, when an agent records an approval decided by a human in chat, then the
revision stays in review, a pending chat decision is listed for that human, and the approval takes
effect when the human confirms it.

#### AC-1.29.2

Given mode `delegation` and an active mandate from the human for this agent and project, when the
agent records an approval, then the revision is approved with the human as approver and the audit
entry names the human, the agent, the token and the quote.

#### AC-1.29.3

Given an expired or revoked mandate, or mode `off`, when the agent records a decision, then it is
rejected with a hint naming the right way.

### REQ-1.30 [Must]

Besides OIDC, a workspace can sign in users with local accounts (e-mail and password), configured
explicitly per installation; the development login stays development-only. Workspace admins
manage users: invite by one-time link (72 hours), disable and re-enable, reset passwords by
one-time link and grant or revoke workspace admin rights; the last workspace admin cannot be
removed. Workspace admins hold admin rights in every project, in the API and the web UI. Humans
can create personal API keys that act with their own roles, expire after at most 365 days, can be
revoked and are shown only once. Passwords and keys never appear in logs or the audit log
(ADR-25).

#### AC-1.30.1

Given an invitation link, when it is used once to set a password, then the user can sign in and a
second use of the link is rejected.

#### AC-1.30.2

Given a workspace admin who is maintainer in a project, when they open the project's members,
agents or settings, then they can change them in the web UI as well as via the API.

#### AC-1.30.3

Given a revoked or expired personal API key, when it is used, then the request is rejected with
401 and the audit log names the key id but not the key.

### REQ-1.31 [Must]

Every signed-in human has one inbox ("Zu erledigen") that lists everything waiting for them and
that they are allowed to act on: spec revisions to review or approve, proposed decisions, tasks in
review, pending chat decisions, open questions (blocking first), catalog revisions in review,
applicability proposals, deviations to approve or that they own and that are due or overdue, and
unresolved comment threads on their own revisions in review. Each item says why it waits and
links to the place where it is handled. The inbox follows the permission rules of each action
(roles, workspace admin, compliance manager, solo mode, deviation approval setting); the web UI
shows its count in the sidebar. Agents have no inbox.

#### AC-1.31.1

Given a revision in review in a team-mode project, when a maintainer who has not approved it
opens the inbox, then the revision is listed with the reason and a link to it; a reader of the
project and its author (without author approval) do not see it.

#### AC-1.31.2

Given a proposed decision, a task in review and a blocking open question in a project, when a
maintainer opens the inbox, then each is listed under its kind, the blocking question before
non-blocking ones, and the inbox count includes them.

#### AC-1.31.3

Given an agent token, when it requests the inbox, then the request is rejected with 403 and a hint.

### REQ-1.32 [Must]

SpecHub documents how agents and humans work with it (working agreement, "Arbeitsweise"): one
versioned Markdown text per project plus a workspace default that applies when a project has
none. Every save is a new version with author, time and note and is audited; project
maintainers edit the project agreement, workspace admins the default; agents read it but never
edit it. Agents receive it through the MCP server (instructions and tool
`get_working_agreement`), the REST API and, in short form, the context bundle. Projects can name
default reviewers that are requested automatically when a review is requested without reviewers.

#### AC-1.32.1

Given a project with its own working agreement, when an agent calls `get_working_agreement` or
fetches a context bundle of the project, then it receives that agreement (the bundle a section
`## Working agreement` in short form); without a project agreement it receives the workspace
default.

#### AC-1.32.2

Given a project with default reviewers, when an agent or a human requests a review of a spec
revision without naming reviewers, then the default reviewers are requested.

#### AC-1.32.3

Given an agent token, when the agent tries to change a project or the workspace working
agreement, then the change is rejected with a hint to suggest it with a question, and no new
version is stored.

### REQ-1.33 [Must]

Local accounts support a second factor: TOTP (RFC 6238) and WebAuthn/passkeys. A workspace admin
can require a second factor for all local accounts or for workspace admins only. Recovery codes
are shown once and stored hashed; a password reset by link does not bypass the second factor.
For OIDC users the installation can require specific `acr`/`amr` values. Creating a personal API
key or changing a factor requires re-authentication within the last 5 minutes.

#### AC-1.33.1

Given a workspace that requires a second factor, when a local user signs in with the correct
password but without a valid TOTP code, then no session is created and the attempt is logged.

#### AC-1.33.2

Given a signed-in user whose last authentication is older than 5 minutes, when they create a
personal API key, then SpecHub asks for re-authentication first.

### REQ-1.34 [Must]

Password policy follows OWASP ASVS 5.0 level 2: scrypt parameters at least N=2^17, r=8, p=1
(older hashes are upgraded on the next successful sign-in); new passwords are checked offline
against a bundled list of at least 10,000 common passwords of the minimum length and against a
configurable list of context words (product name, workspace and organisation names); optionally
against breached passwords via k-anonymity (can be switched off for offline installations).

#### AC-1.34.1

Given a user with an N=2^15 hash, when they sign in successfully, then the stored hash uses the
current parameters.

#### AC-1.34.2

Given the context word "acme", when a user sets the password "acme-acme-2027", then it is rejected
with VALIDATION_FAILED.

### REQ-1.35 [Must]

Secure deployment defaults: the app trusts `X-Forwarded-*` only from configured proxies
(`TRUST_PROXY`, default off); docker compose publishes ports on 127.0.0.1 only and has no default
database password; the runtime database role cannot alter or drop tables and triggers
(migrations run with a separate owner role); `DATABASE_URL` with `sslmode=verify-full` is
supported and documented. The session cookie uses the `__Host-` prefix on HTTPS. All `/api` and
`/auth` responses carry `Cache-Control: no-store`.

#### AC-1.35.1

Given `TRUST_PROXY` is unset, when a client sends `X-Forwarded-For: 1.2.3.4`, then rate limits
and logs use the socket address.

#### AC-1.35.2

Given `NODE_ENV=production` and no `POSTGRES_PASSWORD`, when `docker compose up` runs, then it
fails with an explanatory message.

#### AC-1.35.3

Given the runtime role, when it executes `drop trigger` on `audit_log`, then PostgreSQL refuses.

### REQ-1.36 [Must]

Rate limits apply per actor (session, agent token, API key) to all REST and MCP calls, with
separate, lower limits for expensive operations (exports, search, context bundles, bulk
proposals). Outgoing requests (webhooks, catalog update sources) can be restricted to an
allowlist of hosts (`OUTBOUND_ALLOWED_HOSTS`).

#### AC-1.36.1

Given a read limit of N per minute, when a session performs N+1 audit exports within a minute,
then the last one gets 429 RATE_LIMITED with Retry-After.

### REQ-1.37 [Must]

Security events are logged as dedicated JSON events without secrets: failed sign-ins
(`auth.failed`: method, account id if known, client IP), denied authorizations (`authz.denied`:
actor, permission, object), CSRF header missing, rate limit exceeded, account locked. Users see
their active sessions (created, last seen, user agent) and can end single sessions; workspace
admins can end all sessions of a user or of all users (audited).

#### AC-1.37.1

Given a wrong password, when a local sign-in fails, then one log line with event `auth.failed`
and without the password is written.

#### AC-1.37.2

Given two sessions of a user, when the user ends one in the session list, then only that
session is rejected afterwards.

### REQ-1.38 [Must]

Personal data can be corrected and erased: users edit their display name, workspace admins edit
e-mail addresses of local accounts (audited). Personal fields (names, e-mail addresses) in audit
entries are encrypted per person with a person key that is stored outside the audit log; erasing a
person destroys that key (crypto-shredding), so audit entries stay in place and the hash chain
still verifies while the personal data becomes unreadable. Retention periods are configurable for
app-side technical data (sessions, outbox, deliveries, one-time links) and deleted by a job. The
login page and footer link to the operator's privacy notice and imprint (`PRIVACY_URL`,
`IMPRINT_URL`).

#### AC-1.38.1

Given an erased user, when the audit log is exported, then neither the former name nor the e-mail
address can be read (shown as an erased person) and the hash chain still verifies.

#### AC-1.38.2

Given a user whose person key exists, when an auditor reads the audit log, then names and e-mail
addresses are shown decrypted.

### REQ-1.39 [Must]

Security documentation and supply chain: `docs/security.md` contains the crypto inventory and
key lifecycle (incl. rotation of SESSION_SECRET and WEBHOOK_SECRET_KEY), data classification
with protection requirements and retention, log inventory and security events, resource-heavy
functions and their limits, and remediation time frames for vulnerable dependencies (critical
7 days, high 30 days). CI runs `npm audit --omit=dev` and an image scan, and every release
publishes a CycloneDX SBOM for the npm dependencies and the container image. A `SECURITY.md`
describes how to report vulnerabilities (CRA Annex I part II).

#### AC-1.39.1

Given a high-severity advisory in a production dependency, when CI runs, then the job fails.

## Constraints

- TypeScript throughout, single repository.
- Web UI and REST API in one application; MCP server as separate entry point on the same
  service layer.
- PostgreSQL as the only data store; schema changes only via versioned migrations.
- MCP via the official TypeScript SDK.
- UI language German; code, comments, commits and technical documentation in English.
- Regulated customers (KRITIS, financial sector): human approvals and complete audit trail
  are mandatory; no secrets or spec contents in logs.
- Tests must not be weakened or removed to make them pass.

## Open Questions

- Should answered question objects be part of the Markdown export? (Assumption in ADR-1:
  no, only the free-text section.)
