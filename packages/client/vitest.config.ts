import { defineConfig } from 'vitest/config';
import { withModuleCache, withSharedWorkers } from '../../scripts/vitest-project.js';

export default defineConfig(
  withSharedWorkers(
    import.meta.url,
    withModuleCache({
      test: {
        globalSetup: ['../../scripts/vitest-temp-root.ts'],
        setupFiles: ['./src/test/cleanup.ts'],
        name: '@whombat/client',
        // Above the raised `asyncUtilTimeout` (src/test/cleanup.ts), so a wait that fails says what it waited for.
        testTimeout: 15000,
        include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
      },
    }),
  ),
);
