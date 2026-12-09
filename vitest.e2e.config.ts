import { defineConfig } from 'vitest/config';

// End-to-end tests against a running stack (APP_URL, MCP_URL); see scripts/e2e-compose.sh.
// No global setup: the stack under test owns its database.
export default defineConfig({
  test: {
    include: ['test/e2e/**/*.e2e.ts'],
    fileParallelism: false,
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
