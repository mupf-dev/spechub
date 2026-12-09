---
id: ADR-14
title: Standalone product, not an extension of the existing PM tool
status: Accepted
scope: project
specs: [SPEC-1]
requirements: []
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-14: Standalone product, not an extension of the existing PM tool

## Context

An internal project management tool (Node/JS, SQLite, own MCP) already offers projects,
roles, OIDC, comments, review and decision requests for agents.

## Options

### Extend the PM tool

**Pros**

- Reuses existing features.

**Cons**

- Conflicts with the mandated stack (TypeScript, PostgreSQL, official MCP SDK); its token
  model (tokens inherit user rights) contradicts human-only approvals; production tool for
  internal use would carry customer-grade hardening risk.

### Standalone repository (chosen)

**Pros**

- Clean domain model and stack as mandated.

**Cons**

- Some features are built again.

## Decision

SpecHub is a standalone repository. Concepts proven in the PM tool (workflow-shaped MCP
tools, "agent asks – human decides – agent acknowledges") are adopted as ideas, not code.
The PM tool may later become one integration adapter (ADR-12).

## Consequences

- Project tracking of SpecHub itself happens in the PM tool (project SPEC) until SpecHub can
  host itself.
