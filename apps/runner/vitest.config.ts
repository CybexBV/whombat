import { defineConfig } from 'vitest/config';
import { withModuleCache, withSharedWorkers } from '../../scripts/vitest-project.js';

export default defineConfig(
  withSharedWorkers(
    import.meta.url,
    withModuleCache({
      test: {
        globalSetup: ['../../scripts/vitest-temp-root.ts'],
        name: '@whombat/runner',
        include: ['src/**/*.test.ts'],
        // A temporary directory of each file's own: turns in tests never share the machine's runner scratch space (DG-49).
        setupFiles: ['src/test-setup.ts'],
      },
    }),
  ),
);
