---
id: ADR-17
title: Compliance catalogs live at workspace level and are subscribed by projects
status: Accepted
scope: spec
specs: [SPEC-2]
requirements: [REQ-2.1, REQ-2.2, REQ-2.3, REQ-2.4]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-17: Compliance catalogs live at workspace level and are subscribed by projects

## Context

Organisation-wide requirements (laws, standards, policies) must apply to many projects.
ADR-10 assumed a workspace without own content.

## Options

### Copy catalog requirements into each project spec

**Pros**

- No new concepts.

**Cons**

- Copies drift apart; source updates cannot be propagated; no cross-project view.

### Shared "company spec" referenced across projects

**Pros**

- Reuses the spec model as is.

**Cons**

- Specs are project-scoped and have no notion of applicability, groups or external
  source editions.

### Separate catalog entity at workspace level with subscriptions and mappings (chosen)

**Pros**

- Clear separation: catalogs say what must be met, project specs say how.
- Reuses the revision lifecycle, staleness rules (ADR-15) and audit log (ADR-9).

**Cons**

- New workspace role and new UI area.

## Decision

Add catalogs, catalog revisions, groups and controls at workspace level; projects hold
subscriptions pinned to an approved catalog revision and per-control applicability decisions
mapped to project requirement IDs. A new workspace role `compliance_manager` maintains and
approves catalogs. This amends ADR-10: the workspace now holds content, still one workspace
per installation.

## Consequences

- Phase 1 schema stays valid; catalogs are added by new migrations in phase 7.
- The context bundle and coverage views gain a control layer.
