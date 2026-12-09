---
id: ADR-11
title: MCP server on the official TypeScript SDK, stateless Streamable HTTP, bearer tokens
status: Accepted
scope: project
specs: [SPEC-1]
requirements: [REQ-1.20, REQ-1.21]
decider: mupf-dev
date: 2026-12-10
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

Verified on 2026-12-10 against the npm registry (package metadata and the published type
definitions), the SDK v2 documentation (ts.sdk.modelcontextprotocol.io/v2, serving/http and
the upgrade guide) and the MCP specification 2026-07-28 (basic/transports/streamable-http,
basic/authorization):

- v2 is the stable, documented current line ("the stable release line, implementing the
  2026-07-28 MCP spec"); only dist-tag `latest`: `@modelcontextprotocol/server` 2.5.0,
  `@modelcontextprotocol/client` 2.5.0, `@modelcontextprotocol/node` 2.1.2 (peer: server
  ^2.4). Both depend on zod ^4.2 (we use zod 4.6, shared with `core`).
- `@modelcontextprotocol/sdk` 1.32.2 is the maintenance line (spec up to 2025-11-25, bug and
  security fixes for at least six months after the v2 release of 2026-07-27).
- v2 serving: `createMcpHandler(factory, { legacy: 'stateless', responseMode })` builds a
  fresh `McpServer` per HTTP request (modern 2026-07-28 traffic and stateless fallback for
  2025-era clients; GET/DELETE answer 405); `toNodeHandler(handler)` from
  `@modelcontextprotocol/node` adapts it to `node:http` and forwards `req.auth` as
  `authInfo`. The handler performs no token verification and no Host/Origin check itself.
- `registerTool(name, { title, description, inputSchema, annotations }, cb)` takes a
  Standard Schema object (`z.object(...)`; raw shapes are deprecated). Thrown errors and
  `isError: true` results become tool errors.
- Spec: servers MUST validate `Origin` (403 if present and invalid). Authorization is
  optional; when implemented per the authorization spec, invalid tokens get 401 and RFC 9728
  protected resource metadata is required. The spec does not cover static API tokens; a 401
  with `WWW-Authenticate: Bearer` is RFC 6750 conformant.
- Client: without an `authProvider` a 401 surfaces as `SdkHttpError` with `status` 401; no
  OAuth flow is started.

## Decision

- Use the v2 packages: `@modelcontextprotocol/server` + `@modelcontextprotocol/node` in
  `packages/mcp`, `@modelcontextprotocol/client` for tests.
- Stateless Streamable HTTP at `/mcp` via `createMcpHandler` (default `responseMode: 'auto'`,
  i.e. plain JSON unless a tool emits notifications; default `legacy: 'stateless'`) behind a
  plain `node:http` server that also serves `/health` and `/ready`.
- Each request is authenticated with `Authorization: Bearer <agent token>`, resolved with
  `resolveAgentToken` before the SDK sees it; the resulting `AgentActor` is passed as
  `authInfo.extra` and the per-request server binds its tools to it. Missing or invalid
  token: 401 problem document with `WWW-Authenticate: Bearer realm="spechub"` (plus
  `error="invalid_token"` for a rejected token). Human session cookies are not accepted. No
  OAuth authorization server and no protected resource metadata in this version.
- `Origin` is validated: requests without it (CLI agents) pass; browser origins must match
  `PUBLIC_URL` or `MCP_PUBLIC_URL`, otherwise 403.
- Tools call the same `core` services as REST; domain errors become tool errors with
  `code`, `message` and `hint`. There are no approve/accept tools.

## Consequences

- Clients that only support OAuth discovery need a static bearer header configuration.
- 2025-era clients (stateless fallback) and 2026-07-28 clients are both served.
- The 1.x line would only be reconsidered if a required client cannot talk to v2.
