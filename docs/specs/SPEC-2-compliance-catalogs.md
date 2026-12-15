---
id: SPEC-2
title: Compliance catalogs – organisation-wide requirements across projects
revision: 1
status: Draft
owner: mupf-dev
tags: [compliance, workspace, phase-7]
based_on: null
approved_at: null
approved_by: []
---

# SPEC-2: Compliance catalogs – organisation-wide requirements across projects

## Context and Problem

Teams working for regulated customers must show that their projects satisfy requirements
that do not originate in the project: laws (EU AI Act, NIS2, DORA), standards (ISO/IEC 27001,
ISO/IEC 42001) and frameworks (BSI IT-Grundschutz, NIST SP 800-53, NIST CSF), plus internal
company policies. Today SpecHub only knows project-level specs (SPEC-1), so every project
would have to copy these requirements by hand, they drift apart, and nobody notices when the
source changes.

SPEC-2 adds compliance catalogs at workspace level: versioned, approved collections of
controls that projects subscribe to and map to their own requirements, with the same
immutability, approval, staleness and audit guarantees as specs. Catalog templates can be
imported from machine-readable sources and updated when a new edition is published.

## Goals

- Define requirements once at organisation level and reuse them in many projects.
- Make the mapping control → project requirement → task → evidence visible and exportable
  (statement of applicability).
- Detect and surface changes when a source standard or law is updated.
- Import catalogs from standard formats (OSCAL) and ship legally redistributable templates.

## Non-Goals

- No legal advice and no automatic compliance verdict; SpecHub shows traceability, humans
  judge sufficiency.
- No redistribution of copyrighted standard texts (e.g. ISO); see ADR-19.
- No audit-firm workflows (findings management, certification scheduling) in this version.
- No automatic scraping of websites; updates come from published machine-readable sources
  or manual import.

## Requirements

### REQ-2.1 [Must]

A workspace holds compliance catalogs. A catalog has a stable key (e.g. `AIACT`), title,
source (publisher, URL, edition/version, publication date, licence) and a hierarchy of
groups and controls. Each control has a stable ID within the catalog (e.g. `Art.13`,
`A.8.24`), a title and Markdown text; text may be empty if the licence forbids it.

#### AC-2.1.1

Given a catalog with control `A.8.24`, when a control with the same ID is added to the same
catalog revision, then it is rejected.

### REQ-2.2 [Must]

Catalogs have immutable revisions with the same lifecycle as spec revisions (Draft, In
Review, Approved, Superseded, Rejected). Only workspace compliance managers (a new workspace
role) can approve catalog revisions; agents can only propose.

#### AC-2.2.1

Given an agent token, when it tries to approve a catalog revision, then it is rejected with
`HUMAN_APPROVAL_REQUIRED` and a hint to request a review.

### REQ-2.3 [Must]

A project subscribes to catalogs, completely or to selected groups/controls, pinned to an
approved catalog revision.

#### AC-2.3.1

Given a project subscribed to catalog `AIACT` revision 2, when revision 3 is approved, then
the project stays on revision 2 until a project maintainer upgrades the subscription.

### REQ-2.4 [Must]

For each subscribed control a project records an applicability decision: `applicable` with
links to one or more project requirements (REQ IDs of approved spec revisions), or
`not applicable` with a mandatory justification. Decisions are audited and can be linked to
ADRs.

#### AC-2.4.1

Given a control marked `not applicable` without justification, then saving is rejected.

#### AC-2.4.2

Given a control mapped to REQ-12.3, when REQ-12.3 is shown, then the control appears there,
and vice versa.

### REQ-2.5 [Must]

A compliance coverage view per project shows for every subscribed control: unmapped, not
applicable (with justification), mapped but uncovered by tasks, covered, done with evidence.
It can be exported as statement of applicability (CSV, JSON, Markdown).

#### AC-2.5.1

Given three subscribed controls of which one is unmapped, then the view shows exactly one
unmapped control and the export contains all three with their status.

### REQ-2.6 [Must]

When a project upgrades a subscription to a newer catalog revision, every mapping whose
control changed or was removed is marked stale with the control diff, the same way tasks
become stale on spec changes (ADR-15). New controls appear as unmapped.

#### AC-2.6.1

Given a mapping for control `Art.13` and a new catalog revision that changes `Art.13`, when
the subscription is upgraded, then the mapping is stale and shows the old and new control
text.

### REQ-2.7 [Must]

Catalogs can be imported from OSCAL catalog documents (JSON) and exported to OSCAL; the
mapping and applicability decisions can be exported in an OSCAL-compatible form.

#### AC-2.7.1

Given an OSCAL catalog, when it is imported and exported again, then control IDs, titles,
group structure and control statements are preserved.

### REQ-2.8 [Should]

Catalog updates: a catalog can be linked to an update source (OSCAL URL or Git repository
path). A scheduled job checks for a new edition and creates a draft catalog revision with a
diff for human review; nothing is approved automatically.

#### AC-2.8.1

Given a source that published a new edition, when the check runs, then exactly one draft
revision with the diff is created and an event is emitted; the approved revision is
unchanged.

### REQ-2.9 [Should]

SpecHub ships catalog templates only where redistribution is permitted, with source and
licence attribution shown in the UI and the export: EU AI Act (EU legislation), BSI
Stand-der-Technik-Bibliothek / Grundschutz++ (CC BY-SA 4.0), NIST SP 800-53 and NIST CSF
(US government works). For copyrighted standards (ISO/IEC 27001, ISO/IEC 42001) only a
skeleton with control numbers and neutral short titles is shipped; customers add the
licensed text themselves.

#### AC-2.9.1

Given the ISO/IEC 27001 skeleton, then no control contains text copied from the standard and
the catalog shows a notice that the text must be added from a licensed copy.

### REQ-2.10 [Must]

Agents can read subscribed controls and mappings via REST and MCP, and the context bundle of
a task includes the controls mapped to the task's requirements.

#### AC-2.10.1

Given a task linked to REQ-12.3 which is mapped to control `Art.13`, then the context bundle
lists `Art.13` with catalog, revision and control text.

### REQ-2.11 [Must]

Catalog changes, subscriptions and applicability decisions are written to the audit log
with actor and before/after.

#### AC-2.11.1

Given a mapping change by an agent, then the audit entry names the agent and the token.

### REQ-2.12 [Must]

A control can be marked as applying project-wide: an `applicable` decision with scope
`project` instead of a requirement mapping. Project-wide controls appear in every context
bundle of the project (task and spec target) in short form (catalog, revision, control ID,
title, statement text, no justification), after the controls mapped to the target's
requirements, in catalog and control order. A control may be both project-wide and mapped
to requirements; it then appears once, in the mapped part.

#### AC-2.12.1

Given control `ORG.1` marked applicable project-wide and a task linked to no requirement
that is mapped to a control, when the context bundle of the task is generated, then it
lists `ORG.1` with catalog, revision, title and statement text.

#### AC-2.12.2

Given a project-wide control that is also mapped to the task's requirement, then the bundle
lists it exactly once.

### REQ-2.13 [Must]

A project can record a temporary non-compliance as applicability status `deviation` with a
mandatory justification, an owner (a human project member), a deadline (a date at most 365
days ahead) and optional links to an ADR and a follow-up task. A deviation takes effect only
after a human approves it; who approves is a project setting `deviationApproval`
(`maintainer` default, `compliance_manager`, or `both` for four eyes, ADR-23); agents may
propose but not approve. Before the
deadline a reminder event is emitted (default 14 days ahead); when the deadline passes
without the control being set to `applicable` or the deadline being extended by a new
approval, the deviation becomes `overdue`. Coverage and the statement of applicability show
deviations with owner and deadline and count overdue deviations as gaps; the context bundle
shows active deviations of included controls with their deadline.

#### AC-2.13.1

Given a deviation without owner or deadline, or with a deadline in the past or more than 365
days ahead, then saving is rejected with `VALIDATION_FAILED` naming the missing field.

#### AC-2.13.2

Given an approved deviation with deadline 2027-02-28, when the reminder check runs on
2027-02-14, then exactly one `compliance.deviation_due` event is emitted; when it runs on
2027-03-01, then the deviation is `overdue`, an event `compliance.deviation_overdue` is
emitted and the coverage view counts the control as a gap.

#### AC-2.13.3

Given an agent token, when it tries to approve a deviation, then it is rejected with
`HUMAN_APPROVAL_REQUIRED`.

### REQ-2.14 [Must]

Catalog approval follows the project solo mode rules of ADR-20 at workspace level: a
workspace setting `catalogApprovalMode` (`team` default, `solo`), changeable by workspace
admins only and audited. In `team` mode the author of a catalog revision may not approve it.
In `solo` mode one compliance manager may approve their own catalog revision; unresolved
comments on the revision then require an override with a reason, which is stored with the
approval, written to the audit log and shown on the revision. Agents never approve catalog
revisions in either mode.

#### AC-2.14.1

Given `catalogApprovalMode` `solo` and an unresolved comment on a catalog revision, when its
author, a compliance manager, approves it with an override reason, then the revision is
approved and the audit entry contains the override and the reason; without a reason the
approval is rejected with the list of open points.

#### AC-2.14.2

Given `catalogApprovalMode` `team`, when the author approves their own catalog revision, then
it is rejected with a hint to ask another compliance manager.

### REQ-2.15 [Should]

Catalog approvals and deviation approvals decided by a human in a chat with an agent can be
recorded by that agent as chat decisions (REQ-1.29, ADR-21). For catalogs a workspace setting
`catalogChatDecisions` (`off`, `confirm` default, `delegation` only in catalog solo mode)
applies, and mandates are granted by a compliance manager to an agent for catalogs; deviation
approvals follow the project's `chatDecisions` setting. The recording stores the deciding
human, the agent, the token and the quoted statement; all approval gates still apply.

#### AC-2.15.1

Given `catalogChatDecisions` `confirm`, when an agent records an approval of a catalog
revision decided in chat, then the revision stays in review and the approval takes effect
only when the compliance manager confirms it.

#### AC-2.15.2

Given an active catalog mandate in `delegation` mode, when the agent records the approval,
then the revision is approved with the human as approver and the audit entry names the
human, the agent, the token and the quote.

### REQ-2.16 [Must]

The MCP server offers `list_controls` (subscribed controls of a project with applicability,
or the controls of a catalog revision), `get_control` (control text, catalog revision,
source and licence, and in a project its applicability, mappings and deviation),
`propose_catalog_change` (creates a draft catalog revision based on the latest approved
revision from control and group edits; never modifies an approved revision) and
`propose_mapping` (proposes an applicability decision for a control in a project, which a
human accepts or rejects). Agents need a catalog scope (`read` or `propose`) granted by a
compliance manager for catalog-level tools and their project scope for project-level tools.

#### AC-2.16.1

Given an agent with catalog scope `propose`, when it calls `propose_catalog_change` with a
changed control text, then a draft revision exists with that change, the approved revision
is unchanged and the result carries a hint to request a review.

#### AC-2.16.2

Given an agent with project scope `propose`, when it calls `propose_mapping` for an unmapped
control, then the control shows a proposed decision and stays unmapped in coverage until a
human accepts it.

### REQ-2.17 [Should]

The statement of applicability can additionally be exported as OSCAL (component definition,
version pinned in ADR-24) with one implemented requirement per subscribed control, the
mapped project requirements, and applicability status, justification, owner and deadline as
properties.

#### AC-2.17.1

Given a project with one applicable, one not applicable and one deviating control, when the
OSCAL export is generated, then it validates against the pinned OSCAL component schema and
contains all three controls with their status.

### REQ-2.18 [Must]

A maintainer can review and decide many open mapping proposals at once (ADR-33): the
Compliance tab lists them filtered by catalog, proposed status and proposer, with control,
proposed status and the mapped requirements or justification, and accepts or rejects the
selection (rejecting needs a reason). Each proposal is checked and applied like a single
accept or reject, with the same permission, validation and audit entry; a proposal that
fails is reported with its error and does not block the others, and the batch itself gets
one audit entry. Accepted deviations still need their deviation approval. The inbox „Zu
erledigen“ shows open proposals once per project and catalog with their count.

#### AC-2.18.1

Given an agent proposed an applicable, a not applicable and a deviating mapping and a fourth
proposal was already decided, when a maintainer accepts all four in one request, then the
three open ones are applied with one audit entry each plus one batch entry, the fourth is
reported as failed with its error code and hint, and the deviation is proposed, not
approved.

#### AC-2.18.2

Given open proposals in two catalogs, when a maintainer selects all proposals of one catalog
with proposed status not applicable and rejects them with a reason, then exactly those are
rejected with the reason, the other proposals stay open, and a contributor or agent calling
the bulk accept or reject is refused.

## Constraints

- Builds on SPEC-1; implemented after SPEC-1 acceptance (phase 7).
- Requires the workspace to hold content (changes ADR-10, see ADR-17).
- Licence terms of each source must be respected and shown (ADR-19).
- Same principles as SPEC-1: approved is immutable, agents propose, humans approve, full
  audit trail.

## Open Questions

- Which catalogs should ship first? Assumption: EU AI Act, BSI Grundschutz++, NIST SP
  800-53; ISO skeletons after legal check.
- Should company policies be catalogs of their own (yes, assumed) or a separate concept?
