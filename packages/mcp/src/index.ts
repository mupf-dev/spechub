/** Public API of @spechub/mcp (used by main.ts and by in-process tests). */
export { createMcpHttpServer, jsonLog, type LogFn, type McpHttpOptions } from './server.ts';
export { buildMcpServer, toolError, TOOL_NAMES } from './tools.ts';
