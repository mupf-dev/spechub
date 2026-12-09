// Shared ESLint flat config for all workspaces (ADR-2), re-exported by /eslint.config.js.
// typescript-eslint 8 supports only TypeScript < 6.1 and TypeScript 7 ships no compatible JS
// API. This workspace therefore depends on `typescript` aliased to `typescript@~6.0`, and the
// root `overrides` pin the typescript peer of ts-api-utils/@typescript-eslint/* to the same
// alias, so they get a nested TS 6 copy here while the repo root keeps TypeScript 7 (and its
// `tsc` bin) for `tsc -b`. Only syntax-based rules are enabled; type checking is `tsc -b`.
// Drop this indirection once typescript-eslint supports TypeScript 7.
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      'test-results/**',
      'playwright-report/**',
      '.claude/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },
  {
    files: ['packages/web/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  prettier,
);
