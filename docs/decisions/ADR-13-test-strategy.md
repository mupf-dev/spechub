---
id: ADR-13
title: Test strategy with real PostgreSQL and Playwright
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.27]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-13: Test strategy with real PostgreSQL and Playwright

## Decision

- Unit tests (Vitest) for the service layer with a real PostgreSQL per test run (one
  database per worker, migrated once, each test in a rolled-back transaction where
  possible); pure logic (format, diff, permissions) without DB.
- Integration tests for REST (Fastify `inject`) and MCP (SDK client over HTTP) against the
  real database.
- End-to-end acceptance test (Playwright + MCP client) implementing the nine steps of the
  brief against `docker compose up`.
- CI: Forgejo Actions; heavy jobs `runs-on: buildbox`.

## Consequences

- Tests never mock the database for behaviour that depends on it.
