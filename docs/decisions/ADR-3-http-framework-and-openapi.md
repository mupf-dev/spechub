---
id: ADR-3
title: Fastify with Zod schemas and generated OpenAPI
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.19]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-3: Fastify with Zod schemas and generated OpenAPI

## Context

The REST API needs validation, an OpenAPI description generated from code at a fixed URL,
and the same validation rules as MCP.

## Options

### Express + hand-written OpenAPI

**Pros**

- Familiar.

**Cons**

- OpenAPI drifts from code.

### Fastify + Zod type provider + @fastify/swagger (chosen)

**Pros**

- Zod schemas from `core` are reused for REST validation, MCP tool input schemas and
  OpenAPI generation – one definition, three uses.
- Fast, typed, mature plugin ecosystem.

**Cons**

- Zod-to-JSON-Schema edge cases need care.

### tRPC / Hono

**Pros**

- Very good typing.

**Cons**

- tRPC is not a REST/OpenAPI-first API; Hono offers less on Node for sessions/static files.

## Decision

Fastify 5, `fastify-type-provider-zod`, `@fastify/swagger`; OpenAPI served at
`/api/v1/openapi.json`. Zod schemas live in `core`.

## Consequences

- Any route without schema is a review finding; a test checks that every `/api/v1` route
  appears in the OpenAPI document.
