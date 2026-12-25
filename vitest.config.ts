import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import { KEPT_CACHE } from './scripts/vitest-project.ts';
import { LongestFirst } from './scripts/vitest-sequencer.ts';

// Unit tests for every workspace package. Server integration tests (Postgres) run via `pnpm test:server`; browser
// flows through Playwright (`pnpm e2e:managed`, `pnpm visual`).
export default defineConfig({
  // Persist Vitest's file duration cache (`results.json`) across build-server runs when a per-slot cache dir is given.
  ...(KEPT_CACHE ? { cacheDir: join(KEPT_CACHE, 'vite') } : {}),
  test: {
    globalSetup: ['scripts/vitest-temp-root.ts'],
    projects: [
      'packages/*',
      'apps/*',
      'tools/*',
      'contracts/conformance',
      'scripts/package',
      'scripts/notices',
      'scripts/decision-ids',
      'scripts/vitest-retried',
      'scripts/file-size',
      'scripts/decision-rows',
      'scripts/digger',
      'scripts/i18n',
      'apps/web/css-modules',
    ],
    // Files that can share a worker stay together, and the longest start first: by the last run's times where Vitest
    // kept them, by size where it starts empty (public CI).
    sequence: { sequencer: LongestFirst },
  },
});
