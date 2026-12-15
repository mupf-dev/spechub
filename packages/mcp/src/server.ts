import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import {
  DomainError,
  isReady,
  RateLimiter,
  resolveAgentToken,
  type AgentActor,
  type Db,
} from '@spechub/core';
import { buildMcpServer, EXPENSIVE_TOOLS } from './tools.ts';

/**
 * MCP HTTP endpoint (REQ-1.20, ADR-11): stateless Streamable HTTP at `/mcp` on the v2 SDK
 * (`createMcpHandler` + `toNodeHandler`), one server instance per request. Every request is
 * authenticated with an agent bearer token; human sessions are not accepted.
 */

export type LogFn = (level: string, msg: string, extra?: Record<string, unknown>) => void;

export const jsonLog: LogFn = (level, msg, extra = {}) =>
  console.log(JSON.stringify({ level, time: Date.now(), msg, ...extra }));

export type McpHttpOptions = {
  db: Db;
  log?: LogFn;
  /** Origins (scheme://host[:port]) allowed to call /mcp from a browser. */
  allowedOrigins?: string[];
  /**
   * Host names (without port) accepted in the Host header of /mcp requests; DNS rebinding
   * protection (MCP_ALLOWED_HOSTS). Empty or absent: any host.
   */
  allowedHosts?: string[];
  /**
   * Rate limits per agent token (REQ-1.36): `max` MCP requests and `expensiveMax` expensive
   * tool calls (search, context bundles) per window; 0 or absent disables a limit.
   */
  rateLimits?: { max: number; expensiveMax: number; windowMs: number };
};

/** Hostname of a Host header (`example.com:3001` -> `example.com`, `[::1]:3001` -> `[::1]`). */
export function hostnameOf(host: string | undefined): string | null {
  if (!host) return null;
  try {
    return new URL(`http://${host}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Error codes that mean an authorization was refused (security event `authz.denied`). */
const DENIED = new Set(['FORBIDDEN', 'SCOPE_INSUFFICIENT', 'HUMAN_APPROVAL_REQUIRED']);

const BEARER = /^Bearer\s+(\S+)\s*$/i;
const REALM = 'Bearer realm="spechub"';
const INVALID_TOKEN_HINT =
  'Token unknown, expired or revoked – ask a project admin for a new token';

function problem(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { 'Content-Type': 'application/problem+json; charset=utf-8', ...headers });
  res.end(JSON.stringify({ status, ...body }));
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

type AuthedRequest = IncomingMessage & {
  auth?: { token: string; clientId: string; scopes: string[]; extra: { actor: AgentActor } };
};

/** Creates the HTTP server (not yet listening) with /health, /ready and /mcp. */
export function createMcpHttpServer(opts: McpHttpOptions): Server & { closeMcp(): Promise<void> } {
  const log = opts.log ?? jsonLog;
  const allowedOrigins = new Set(opts.allowedOrigins ?? []);
  const allowedHosts = new Set((opts.allowedHosts ?? []).map((h) => h.toLowerCase()));
  const windowMs = opts.rateLimits?.windowMs ?? 60_000;
  const requestLimit = new RateLimiter(opts.rateLimits?.max ?? 0, windowMs);
  const expensiveLimit = new RateLimiter(opts.rateLimits?.expensiveMax ?? 0, windowMs);
  const handler = createMcpHandler(
    ({ authInfo, requestInfo }) => {
      const actor = (authInfo?.extra as { actor?: AgentActor } | undefined)?.actor;
      if (!actor) throw new Error('unauthenticated request reached the MCP handler');
      const requestId = requestInfo?.headers.get('x-request-id') ?? undefined;
      return buildMcpServer(
        opts.db,
        actor,
        (e) => {
          log(e.ok ? 'info' : 'warn', 'tool call', {
            ...e,
            agentId: actor.agentId,
            tokenId: actor.tokenId,
            requestId,
          });
          // Security event (REQ-1.37): a refused tool call.
          if (e.code && DENIED.has(e.code)) {
            log('warn', 'authz.denied', {
              event: 'authz.denied',
              actor: { kind: 'agent', id: actor.agentId, tokenId: actor.tokenId },
              permission: e.permission ?? null,
              object: `tool:${e.tool}`,
              code: e.code,
              requestId,
            });
          }
        },
        requestId,
        (tool) => {
          if (!EXPENSIVE_TOOLS.has(tool)) return;
          const r = expensiveLimit.hit(`token:${actor.tokenId}`);
          if (r.ok) return;
          log('warn', 'rate limit exceeded', {
            event: 'rate_limit.exceeded',
            tool,
            agentId: actor.agentId,
            tokenId: actor.tokenId,
          });
          throw new DomainError(
            'RATE_LIMITED',
            `Too many expensive tool calls (search, context bundles). Retry in ${r.retryAfterSeconds} s.`,
            {
              hint: `Wait ${r.retryAfterSeconds} seconds before calling ${tool} again; reuse earlier results instead of repeating the call.`,
              details: { retryAfterSeconds: r.retryAfterSeconds },
            },
          );
        },
      );
    },
    {
      onerror: (err) => log('error', 'mcp handler error', { error: err.message }),
      logger: {
        debug: () => {},
        warn: (...args: unknown[]) => log('warn', 'mcp sdk', { detail: String(args[0]) }),
      },
    },
  );
  const node = toNodeHandler(handler, {
    onerror: (err) => log('error', 'mcp adapter error', { error: err.message }),
  });

  async function handleMcp(req: AuthedRequest, res: ServerResponse, requestId: string) {
    if (allowedHosts.size > 0) {
      const host = hostnameOf(req.headers.host);
      if (host === null || !allowedHosts.has(host)) {
        return problem(res, 403, {
          type: 'urn:spechub:problem:forbidden',
          title: 'Forbidden',
          code: 'HOST_NOT_ALLOWED',
          detail: 'Host not allowed.',
          hint: 'Connect via the configured MCP URL (MCP_PUBLIC_URL); the operator lists accepted host names in MCP_ALLOWED_HOSTS.',
          requestId,
        });
      }
    }
    // Spec (Streamable HTTP): servers MUST validate Origin; browsers send it, CLI clients do not.
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      return problem(res, 403, {
        type: 'urn:spechub:problem:forbidden',
        title: 'Forbidden',
        code: 'FORBIDDEN',
        detail: 'Origin not allowed.',
        requestId,
      });
    }
    const m = BEARER.exec(req.headers.authorization ?? '');
    const actor = m ? await resolveAgentToken(opts.db, m[1]!) : null;
    if (!actor) {
      // Security event (REQ-1.37) for a presented but invalid token; never the token itself.
      if (m) {
        log('warn', 'auth.failed', {
          event: 'auth.failed',
          method: 'agent_token',
          accountId: null,
          reason: 'invalid_token',
          clientIp: req.socket.remoteAddress ?? null,
          requestId,
        });
      }
      return problem(
        res,
        401,
        {
          type: 'urn:spechub:problem:unauthenticated',
          title: 'Unauthorized',
          code: 'UNAUTHENTICATED',
          detail: m ? 'Invalid bearer token.' : 'Agent bearer token required.',
          hint: m
            ? INVALID_TOKEN_HINT
            : 'Send Authorization: Bearer sh_… with an agent token (created by a project admin).',
          requestId,
        },
        { 'WWW-Authenticate': m ? `${REALM}, error="invalid_token"` : REALM },
      );
    }
    const limited = requestLimit.hit(`token:${actor.tokenId}`);
    if (!limited.ok) {
      log('warn', 'rate limit exceeded', {
        event: 'rate_limit.exceeded',
        requestId,
        agentId: actor.agentId,
        tokenId: actor.tokenId,
      });
      return problem(
        res,
        429,
        {
          type: 'urn:spechub:problem:rate-limited',
          title: 'Too Many Requests',
          code: 'RATE_LIMITED',
          detail: `Too many MCP requests with this token. Retry in ${limited.retryAfterSeconds} s.`,
          hint: 'Wait until the time given in the Retry-After header and slow down; back off exponentially.',
          requestId,
        },
        { 'Retry-After': String(limited.retryAfterSeconds) },
      );
    }
    req.headers['x-request-id'] = requestId;
    req.auth = { token: 'redacted', clientId: actor.agentId, scopes: [], extra: { actor } };
    res.on('finish', () =>
      log('info', 'mcp request', {
        requestId,
        method: req.method,
        status: res.statusCode,
        agentId: actor.agentId,
        tokenId: actor.tokenId,
      }),
    );
    await node(req, res);
  }

  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const requestId = randomUUID();
    if (path === '/health' && req.method === 'GET') return json(res, 200, { status: 'ok' });
    if (path === '/ready' && req.method === 'GET') {
      void isReady(opts.db).then((ok) =>
        ok
          ? json(res, 200, { status: 'ready' })
          : problem(res, 503, {
              type: 'urn:spechub:problem:not-ready',
              title: 'Service Unavailable',
              code: 'NOT_READY',
              detail: 'Database unreachable or migrations pending.',
            }),
      );
      return;
    }
    if (path === '/mcp') {
      handleMcp(req as AuthedRequest, res, requestId).catch((err: unknown) => {
        log('error', 'mcp request failed', {
          requestId,
          error: err instanceof Error ? err.message : String(err),
        });
        if (!res.headersSent) {
          problem(res, 500, {
            type: 'urn:spechub:problem:internal',
            title: 'Internal Server Error',
            code: 'INTERNAL',
            detail: 'Internal error.',
            requestId,
          });
        } else res.end();
      });
      return;
    }
    return problem(res, 404, {
      type: 'urn:spechub:problem:not-found',
      title: 'Not Found',
      code: 'NOT_FOUND',
      detail: `No route for ${req.method} ${path}`,
      hint: 'The MCP endpoint is /mcp (Streamable HTTP, POST).',
    });
  });
  return Object.assign(server, { closeMcp: () => handler.close() });
}
