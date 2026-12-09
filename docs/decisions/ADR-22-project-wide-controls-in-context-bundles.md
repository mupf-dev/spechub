---
id: ADR-22
title: Project-wide controls appear in every context bundle
status: Accepted
scope: spec
specs: [SPEC-2]
requirements: [REQ-2.12, REQ-2.10, REQ-2.4]
decider: mupf-dev
date: 2026-12-10
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-22: Project-wide controls appear in every context bundle

## Context

REQ-2.10 puts only controls into a context bundle that are mapped to the requirements of the
task. Cross-cutting rules (repository hosting, build infrastructure, secrets handling,
publication rules) apply to all work in a project but belong to no functional requirement, so
agents working from the bundle would not see them.

## Options

### Framework spec with requirements every task must link

**Pros**

- No change to SPEC-2.

**Cons**

- Every task needs extra links; forgetting one silently drops the rule from the bundle.

### Rules only outside SpecHub (agent instruction files, hooks)

**Pros**

- No implementation effort.

**Cons**

- The bundle is incomplete; agents without these files see nothing.

### Applicability scope `project` on the control decision (chosen)

**Pros**

- Same pattern as project-wide decisions, which the bundle already includes.
- No placeholder requirements.

**Cons**

- Large catalogs marked project-wide would bloat every bundle.

## Decision

An `applicable` decision has `scope: 'requirements' | 'project'`; `project` needs no
requirement mapping but may have one. The context bundle gets a section `## Controls` after
`## Decisions`: first the controls mapped to the target's requirements (full text with
mapping), then project-wide controls in short form (catalog key, revision, control ID, title,
statement text), each control once, ordered by catalog key and control order. Active and
overdue deviations of listed controls carry their deadline. Marking a control project-wide is
a normal applicability write (maintainer+, audited); agents may propose it.

## Consequences

- Coverage treats a project-wide control as mapped; it is covered when its follow-up tasks
  (if any) are done, otherwise it shows as "project-wide" without task coverage.
- Bundle size grows with each project-wide control; the UI shows the count per project so
  maintainers keep the set small.
