import { defineConfig } from 'vitest/config';

/** E2E tests drive the built Electron app (`npm run test:e2e` builds first). */
export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.e2e.ts', 'tests/bench/**/*.e2e.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
