---
id: ADR-2
title: Repository layout, runtime and tooling
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.25]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-2: Repository layout, runtime and tooling

## Context

The brief requires TypeScript throughout in one repository, UI + REST as one application and
the MCP server as a separate entry point on the same service layer.

## Options

### Single package with several entry points

**Pros**

- Minimal tooling.

**Cons**

- Browser and server code share one dependency graph; boundaries only by convention.

### npm workspaces with packages core, server, mcp, web (chosen)

**Pros**

- The service layer (`core`) is a real package boundary; `server` and `mcp` can only reach
  the database through it.
- Separate build targets for browser and Node.

**Cons**

- Slightly more configuration.

## Decision

npm workspaces on Node.js 24 LTS (npm ships with Node, no extra package manager in images):

- `packages/core` – domain model, service layer, permissions, Markdown format, DB access,
  migrations.
- `packages/server` – Fastify app: REST API `/api/v1`, auth, serves the built web UI.
- `packages/mcp` – MCP server entry point (Streamable HTTP).
- `packages/web` – React SPA built with Vite.

TypeScript 7 for type checking, Vitest for tests, ESLint + Prettier for style. One
container image with two commands (`server`, `mcp`).

## Consequences

- Versions are pinned in `package-lock.json`; upgrades are deliberate.
- TypeScript is executed directly by Node.js (type stripping, `erasableSyntaxOnly`); `tsc` only type-checks. Only the web UI has a build step (Vite).
- Heavy builds and test suites run on the build box / CI, not on the small dev host.
