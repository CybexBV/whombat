import { defineConfig } from 'vitest/config';
import { withModuleCache, withSharedWorkers } from '../../scripts/vitest-project.js';

export default defineConfig(
  withSharedWorkers(
    import.meta.url,
    withModuleCache({
      test: {
        globalSetup: ['../../scripts/vitest-temp-root.ts'],
        name: '@whombat/secure-channel',
        include: ['test/**/*.test.ts'],
        exclude: ['test/**/*.browser.test.ts'],
        testTimeout: 30_000,
      },
    }),
  ),
);
