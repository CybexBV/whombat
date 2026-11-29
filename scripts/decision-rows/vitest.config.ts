import { defineProject } from 'vitest/config';
import { withModuleCache } from '../vitest-project.js';

// DECISIONS.md rows stay short (`pnpm lint` runs scripts/decision-rows/rows.ts).
export default defineProject(
  withModuleCache({
    test: {
      globalSetup: ['../vitest-temp-root.ts'],
      name: 'decision-rows',
      include: ['*.test.ts'],
    },
  }),
);
