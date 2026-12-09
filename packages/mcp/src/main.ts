import { createServer, type ServerResponse } from 'node:http';
import { ConfigError, createDb, isReady, loadConfig } from '@spechub/core';

/**
 * Placeholder MCP server (phase 1): health/readiness for docker compose. The MCP tools
 * arrive in phase 5 (ADR-11); until then /mcp answers 501.
 */
const log = (level: string, msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ level, time: Date.now(), msg, ...extra }));

const config = (() => {
  try {
    return loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      log('fatal', err.message);
      process.exit(1);
    }
    throw err;
  }
})();

const db = createDb(config.DATABASE_URL, 2);

const json = (res: ServerResponse, status: number, body: unknown, type = 'application/json') => {
  res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8` });
  res.end(JSON.stringify(body));
};

const server = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/health' && req.method === 'GET') return json(res, 200, { status: 'ok' });
  if (path === '/ready' && req.method === 'GET') {
    void isReady(db).then((ok) =>
      ok
        ? json(res, 200, { status: 'ready' })
        : json(
            res,
            503,
            {
              type: 'urn:spechub:problem:not-ready',
              title: 'Service Unavailable',
              status: 503,
              code: 'NOT_READY',
              detail: 'Database unreachable or migrations pending.',
            },
            'application/problem+json',
          ),
    );
    return;
  }
  if (path === '/mcp' || path?.startsWith('/mcp/')) {
    return json(
      res,
      501,
      {
        type: 'urn:spechub:problem:not-implemented',
        title: 'Not Implemented',
        status: 501,
        code: 'NOT_IMPLEMENTED',
        detail: 'MCP tools arrive in phase 5.',
        hint: 'Use the REST API under /api/v1 in the meantime.',
      },
      'application/problem+json',
    );
  }
  return json(
    res,
    404,
    {
      type: 'urn:spechub:problem:not-found',
      title: 'Not Found',
      status: 404,
      code: 'NOT_FOUND',
      detail: `No route for ${req.method} ${path}`,
    },
    'application/problem+json',
  );
});

server.listen(config.MCP_PORT, '0.0.0.0', () =>
  log('info', 'mcp placeholder listening', { port: config.MCP_PORT }),
);

const shutdown = (signal: string) => {
  log('info', 'shutting down', { signal });
  setTimeout(() => process.exit(1), 10_000).unref();
  server.close(() => {
    void db.destroy().finally(() => process.exit(0));
  });
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
