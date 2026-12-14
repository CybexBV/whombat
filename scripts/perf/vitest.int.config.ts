import { defineConfig } from 'vitest/config';
import { withModuleCache } from '../vitest-project.js';

export default defineConfig(
  withModuleCache({
    test: {
      globalSetup: ['../vitest-temp-root.ts'],
      name: 'perf-lab-int',
      include: ['scripts/perf/**/*.int.test.ts'],
      testTimeout: 60_000,
      hookTimeout: 60_000,
    },
  }),
);
