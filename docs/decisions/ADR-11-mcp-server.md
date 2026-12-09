---
id: ADR-11
title: MCP server on the official TypeScript SDK, stateless Streamable HTTP, bearer tokens
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.20, REQ-1.21]
decider: mupf-dev
date: 2026-12-09
origin: {kind: agent, actor: claude, task: null}
supersedes: null
superseded_by: null
---

# ADR-11: MCP server on the official TypeScript SDK, stateless Streamable HTTP, bearer tokens

## Context

The official TypeScript SDK currently exists as `@modelcontextprotocol/sdk` 1.32 and as the
split v2 packages `@modelcontextprotocol/server` 2.5 / `@modelcontextprotocol/node` 2.1
(npm, checked 2026-12-09). The MCP authorization spec describes OAuth 2.1 for remote
servers; the brief mandates the same agent token as REST.

## Decision

- Package choice is verified against the SDK documentation at the start of phase 5 and
  recorded here before implementation; default: the v2 server package if it is the
  documented current line.
- Stateless Streamable HTTP at `/mcp`; each request authenticated with
  `Authorization: Bearer <agent token>`. No OAuth authorization server in this version;
  the server answers 401 with a `WWW-Authenticate: Bearer` header.
- Tools call the same `core` services as REST.

## Consequences

- Clients that only support OAuth discovery need a static bearer header configuration.
