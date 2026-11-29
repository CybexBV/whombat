import { defineProject } from 'vitest/config';
import { withModuleCache } from '../vitest-project.js';

// The reporter that names tests which passed only on fast-test's retry.
export default defineProject(
  withModuleCache({
    test: {
      globalSetup: ['../vitest-temp-root.ts'],
      name: 'vitest-retried',
      include: ['*.test.ts'],
    },
  }),
);
