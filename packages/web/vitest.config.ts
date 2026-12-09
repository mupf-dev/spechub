import { defineConfig } from 'vitest/config';

// Local config so the web tests run without the core database globalSetup:
//   npx vitest run --root packages/web
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
});
