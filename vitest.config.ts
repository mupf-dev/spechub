import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    globalSetup: ['packages/core/test/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 20000,
    // Setup hooks of the integration suites do as much database work as the tests themselves.
    hookTimeout: 20000,
  },
});
