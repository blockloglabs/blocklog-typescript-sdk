import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The production tsconfig excludes tests, so explicitly lower legacy decorators.
  oxc: {
    decorator: { legacy: true, emitDecoratorMetadata: true },
  },
  test: {
    environment: 'node',

    clearMocks: true,
    restoreMocks: true,

    pool: 'forks',

    testTimeout: 60000,
    hookTimeout: 10000,

    include: [
      'tests/**/*.test.ts',
    ],

    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'tests/backend-compat/**',
    ],

    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        '**/node_modules/**',
        '**/dist/**',
        'tests/backend-compat/**',
      ],
    },
  },
});
