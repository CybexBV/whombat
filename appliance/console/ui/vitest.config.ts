import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const vendor = (p: string) => fileURLToPath(new URL(`./vendor/whombat-app/${p}`, import.meta.url));
const localRun = process.env.CI !== 'true';
const keptCache = process.env.FAST_TEST_CACHE_DIR;

export default defineConfig({
  resolve: {
    alias: [
      { find: '@whombat/avatars/react', replacement: vendor('avatars/src/react.tsx') },
      { find: '@whombat/avatars/urls', replacement: vendor('avatars/src/urls.ts') },
      { find: '@whombat/avatars/figures', replacement: vendor('avatars/src/figures.ts') },
      { find: '@whombat/avatars/figure-urls', replacement: vendor('avatars/src/figureUrls.ts') },
      { find: '@whombat/avatars/elder-urls', replacement: vendor('avatars/src/elderUrls.ts') },
      { find: '@whombat/avatars/looks', replacement: vendor('avatars/src/looks.ts') },
      { find: '@whombat/avatars/look-context', replacement: vendor('avatars/src/lookContext.ts') },
      { find: '@whombat/avatars', replacement: vendor('avatars/src/index.ts') },
      { find: '@whombat/brand/react', replacement: vendor('brand/src/react.tsx') },
      { find: '@whombat/brand', replacement: vendor('brand/src/index.ts') },
      { find: '@whombat/screen/react', replacement: vendor('screen/src/react.tsx') },
      { find: '@whombat/screen/fixtures', replacement: vendor('screen/src/fixtures.ts') },
      { find: '@whombat/screen', replacement: vendor('screen/src/index.ts') },
    ],
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
    ...(localRun || keptCache
      ? {
          fsModuleCache: true,
          ...(keptCache ? { fsModuleCachePath: join(keptCache, 'console-ui-vitest') } : {}),
        }
      : {}),
  },
});
