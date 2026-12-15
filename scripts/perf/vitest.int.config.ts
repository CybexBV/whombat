import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { withModuleCache } from '../vitest-project.js';

const ROOT = resolve(import.meta.dirname, '../..');

export default defineConfig(
  withModuleCache({
    root: import.meta.dirname,
    resolve: {
      alias: [
        { find: /^@whombat\/core$/, replacement: resolve(ROOT, 'packages/core/src/index.ts') },
        { find: /^@whombat\/core\/(.+)$/, replacement: resolve(ROOT, 'packages/core/src/$1') },
        { find: /^@whombat\/protocol$/, replacement: resolve(ROOT, 'packages/protocol/src/index.ts') },
        { find: /^@whombat\/protocol\/(.+)$/, replacement: resolve(ROOT, 'packages/protocol/src/$1') },
        {
          find: /^@whombat\/secure-channel$/,
          replacement: resolve(ROOT, 'packages/secure-channel/src/index.ts'),
        },
        {
          find: /^@whombat\/secure-channel\/(.+)$/,
          replacement: resolve(ROOT, 'packages/secure-channel/src/$1'),
        },
        { find: /^@whombat\/client$/, replacement: resolve(ROOT, 'packages/client/src/index.ts') },
        { find: /^@whombat\/client\/(.+)$/, replacement: resolve(ROOT, 'packages/client/src/$1') },
        {
          find: /^@whombat\/digger\/chatgpt-auth$/,
          replacement: resolve(ROOT, 'packages/digger/src/routes/chatgpt/auth.ts'),
        },
        {
          find: /^@whombat\/digger\/skill-catalog$/,
          replacement: resolve(ROOT, 'packages/digger/src/skills/available.ts'),
        },
        {
          find: /^@whombat\/digger\/skills-scan$/,
          replacement: resolve(ROOT, 'packages/digger/src/skills/scan.ts'),
        },
        { find: /^@whombat\/digger$/, replacement: resolve(ROOT, 'packages/digger/src/index.ts') },
        { find: /^@whombat\/digger\/(.+)$/, replacement: resolve(ROOT, 'packages/digger/src/$1') },
        { find: /^@whombat\/fixtures$/, replacement: resolve(ROOT, 'packages/fixtures/src/index.ts') },
        { find: /^postgres$/, replacement: resolve(ROOT, 'apps/server/node_modules/postgres') },
        { find: /^drizzle-orm$/, replacement: resolve(ROOT, 'apps/server/node_modules/drizzle-orm') },
        {
          find: /^drizzle-orm\/(.+)$/,
          replacement: resolve(ROOT, 'apps/server/node_modules/drizzle-orm/$1'),
        },
        { find: /^zod$/, replacement: resolve(ROOT, 'packages/core/node_modules/zod') },
        { find: /^fflate$/, replacement: resolve(ROOT, 'packages/protocol/node_modules/fflate') },
        {
          find: /^@tanstack\/query-core$/,
          replacement: resolve(ROOT, 'packages/client/node_modules/@tanstack/query-core'),
        },
        {
          find: /^@noble\/curves\/(.+)$/,
          replacement: resolve(ROOT, 'packages/core/node_modules/@noble/curves/$1'),
        },
        {
          find: /^@noble\/hashes\/(.+)$/,
          replacement: resolve(ROOT, 'packages/core/node_modules/@noble/hashes/$1'),
        },
        {
          find: /^uint8arraylist$/,
          replacement: resolve(ROOT, 'packages/secure-channel/node_modules/uint8arraylist'),
        },
      ],
    },
    test: {
      globalSetup: ['../vitest-temp-root.ts'],
      name: 'perf-experiments-int',
      include: ['tests/**/*.int.test.ts'],
      // `pg_stat_wal` is cluster-wide; run the three files sequentially so sibling DB writes do not skew WAL checks.
      fileParallelism: false,
      testTimeout: 120_000,
      hookTimeout: 120_000,
    },
  }),
);
