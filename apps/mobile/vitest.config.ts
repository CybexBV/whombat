import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vitest/config';
import { withModuleCache, withSharedWorkers } from '../../scripts/vitest-project.js';

const require = createRequire(import.meta.url);
const { isRuntimeFile, runtimeDataUrl } = require('./preview-runtime.cjs') as {
  isRuntimeFile: (file: string) => boolean;
  runtimeDataUrl: (src: string) => string;
};

/** A picture required by name (the bundles of figures, cards and looks, as Metro needs them): its literal. */
const REQUIRED_PICTURE = /require\((['"])([^'"]+\.(?:webp|png))\1\)/g;

/**
 * Pictures are image assets, as Metro bundles them: a test sees the file's path, whether the code imports the picture
 * or requires it by name.
 */
const pictures: Plugin = {
  name: 'whombat-pictures',
  enforce: 'pre',
  load(id) {
    const file = id.split('?')[0] ?? id;
    if (!/\.(webp|png)$/.test(file)) return null;
    return `export default ${JSON.stringify(file)};`;
  },
  transform(code, id) {
    const file = id.split('?')[0] ?? id;
    if (!/\.tsx?$/.test(file) || !code.includes('require(')) return null;
    const out = code.replace(REQUIRED_PICTURE, (_, _quote, spec: string) => JSON.stringify(spec));
    return out === code ? null : { code: out, map: null };
  },
};

/** The browser runtimes are `data:` URLs of their bytes, as Metro makes them (`preview-runtime.cjs`). */
const runtimeUrls: Plugin = {
  name: 'whombat-runtime-urls',
  enforce: 'pre',
  load(id) {
    const file = id.split('?')[0] ?? id;
    if (!isRuntimeFile(file)) return null;
    return `export default ${JSON.stringify(runtimeDataUrl(readFileSync(file, 'utf8')))};`;
  },
};

const standIn = (file: string) => fileURLToPath(new URL(`./src/test/native/${file}`, import.meta.url));

/**
 * Mostly logic (view models, the avatar pictures, session helpers). The render tests (`*.render.test.tsx`) draw a
 * screen's parts with `react-test-renderer`; React Native and the native modules are stand-ins that draw plain
 * elements (`src/test/native/`), so a test reads the words, labels and buttons a screen shows.
 */
export default defineConfig(
  withSharedWorkers(
    import.meta.url,
    withModuleCache({
      plugins: [pictures, runtimeUrls],
      resolve: {
        alias: [
          { find: /^react-native$/, replacement: standIn('react-native.ts') },
          {
            find: /^(expo|expo-clipboard|expo-image|expo-system-ui|expo-file-system|react-native-safe-area-context)$/,
            replacement: standIn('expo.ts'),
          },
          { find: /^react-native-svg$/, replacement: standIn('svg.ts') },
          { find: /^lucide-react-native\/icons\/.+$/, replacement: standIn('expo.ts') },
        ],
        // As Metro does: the shared client's hooks use the app's React and query cache, never a second copy.
        dedupe: ['react', '@tanstack/react-query', '@tanstack/query-core'],
      },
      test: {
        globalSetup: ['../../scripts/vitest-temp-root.ts'],
        name: '@whombat/mobile',
        environment: 'node',
        include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'modules/**/*.test.ts'],
        setupFiles: ['./src/test/setup.ts'],
        // As web and admin: a test's first import of the copy transforms the contracts' sources, which takes seconds while
        // the whole repository's suites run at once.
        testTimeout: 15000,
      },
    }),
  ),
);
