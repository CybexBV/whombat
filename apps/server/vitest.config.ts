import { defineConfig } from 'vitest/config';
import { withModuleCache, withSharedWorkers } from '../../scripts/vitest-project.js';

// Unit tests only. Tests that need Postgres are named *.int.test.ts and run via `pnpm test:server`.
export default defineConfig(
  withSharedWorkers(
    import.meta.url,
    withModuleCache({
      test: {
        globalSetup: ['../../scripts/vitest-temp-root.ts'],
        name: '@whombat/server',
        include: ['src/**/*.test.ts'],
        exclude: ['src/**/*.int.test.ts'],
      },
    }),
    {
      // Measures process-wide `heapUsed + arrayBuffers` delta while streaming a 50 MiB file; needs a clean worker heap.
      extraIsolated: ['src/finance/reports/exif-strip.test.ts'],
    },
  ),
);
