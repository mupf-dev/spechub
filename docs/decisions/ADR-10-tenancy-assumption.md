---
id: ADR-10
title: One workspace per installation (assumption)
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.1]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-10: One workspace per installation (assumption)

## Context

The brief names workspaces (team/organisation) but no workspace management.

## Decision

The data model has a `workspaces` table and every project references one, but the UI and API
operate on a single default workspace created at first start. Multi-workspace management is
left open.

## Consequences

- Adding multi-workspace later needs no schema change, only UI/API.
