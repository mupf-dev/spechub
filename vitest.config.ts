import { defineConfig } from 'vitest/config';

// One personal data key (ADR-26) for the migration in globalSetup and every test process.
const PERSONAL_DATA_KEY = (process.env.PERSONAL_DATA_KEY ||=
  'test-personal-data-key-0123456789abcdef');

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    globalSetup: ['packages/core/test/global-setup.ts'],
    env: { PERSONAL_DATA_KEY },
    fileParallelism: false,
    testTimeout: 20000,
    // Setup hooks of the integration suites do as much database work as the tests themselves.
    hookTimeout: 20000,
  },
});
