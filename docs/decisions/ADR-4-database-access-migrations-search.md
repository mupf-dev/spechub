---
id: ADR-4
title: Database access with Kysely, versioned migrations, PostgreSQL full-text search
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.23, REQ-1.25]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-4: Database access with Kysely, versioned migrations, PostgreSQL full-text search

## Context

PostgreSQL is the only store; schema changes only via versioned migrations; search with
Postgres built-ins.

## Options

### ORM (Prisma, TypeORM)

**Pros**

- Fast start.

**Cons**

- Generated clients, weaker control over transactions, triggers and tsvector.

### Drizzle

**Pros**

- Typed, SQL-like.

**Cons**

- Migration generation from schema diff hides SQL that reviewers in regulated settings want
  to see.

### Kysely + node-postgres, hand-written migrations (chosen)

**Pros**

- Typed query builder, explicit SQL, full control of transactions.
- Migrations are numbered TypeScript files applied by Kysely's Migrator, recorded in a
  migration table; no automatic schema diffing.

**Cons**

- Table types are maintained by hand.

## Decision

Kysely + `pg`. Migrations in `packages/core/src/db/migrations/NNNN_name.ts`, applied on
startup of the app (MCP waits for readiness). Full-text search via a generated `tsvector`
column per searchable entity with the `simple` configuration (content language may be German
or English) and GIN indexes, ranked with `ts_rank_cd` (cover density: term proximity counts; changed 2026-12-15, SpecHub ADR-32), prefix matching for the last term.

## Consequences

- Language-specific stemming is not applied; can be switched per project later.
- Migrations are never edited after release, only added.
