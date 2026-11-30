import { defineProject } from 'vitest/config';
import { withModuleCache } from '../vitest-project.js';

export default defineProject(
  withModuleCache({
    test: {
      globalSetup: ['../vitest-temp-root.ts'],
      name: 'digger-scripts',
      include: ['*.test.ts'],
    },
  }),
);
