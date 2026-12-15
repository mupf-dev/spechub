import { ConfigError, configurePersonalData, createDb, loadConfig } from '@spechub/core';
import { createMcpHttpServer, jsonLog as log } from './server.ts';

/**
 * MCP server entry point (REQ-1.20, ADR-11): Streamable HTTP at /mcp on MCP_PORT, plus
 * /health and /ready for docker compose. Structured JSON logs without tokens or content.
 */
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

configurePersonalData({
  key: config.PERSONAL_DATA_KEY,
  previousKeys: config.PERSONAL_DATA_KEY_PREVIOUS,
});
const db = createDb(config.DATABASE_URL, 4);
const origins = [config.PUBLIC_URL, config.MCP_PUBLIC_URL]
  .filter((u): u is string => !!u)
  .map((u) => new URL(u).origin);

const server = createMcpHttpServer({
  db,
  log,
  allowedOrigins: origins,
  allowedHosts: config.MCP_ALLOWED_HOSTS,
  rateLimits: {
    max: config.RATE_LIMIT_MCP_MAX,
    expensiveMax: config.RATE_LIMIT_EXPENSIVE_MAX,
    windowMs: config.RATE_LIMIT_WINDOW_SECONDS * 1000,
  },
});

server.listen(config.MCP_PORT, '0.0.0.0', () =>
  log('info', 'mcp server listening', { port: config.MCP_PORT, path: '/mcp' }),
);

const shutdown = (signal: string) => {
  log('info', 'shutting down', { signal });
  setTimeout(() => process.exit(1), 10_000).unref();
  void server.closeMcp().finally(() =>
    server.close(() => {
      void db.destroy().finally(() => process.exit(0));
    }),
  );
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
