import { defineProject } from 'vitest/config';
import { withModuleCache } from '../vitest-project.js';

// Big code files may only shrink (`pnpm lint` runs scripts/file-size/sizes.ts).
export default defineProject(
  withModuleCache({
    test: {
      globalSetup: ['../vitest-temp-root.ts'],
      name: 'file-size',
      include: ['*.test.ts'],
    },
  }),
);
