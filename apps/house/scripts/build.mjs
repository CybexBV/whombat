// Bundles `@whombat/house` into a self-contained Node 24 ESM file (`dist/main.js`) that runs with `node dist/main.js`.
// Node 24 built-ins including `node:sqlite` stay external, and `serialport` / `@serialport/bindings-cpp` are aliased
// to the same pure-JS stand-in the install uses (stubs/serialport-bindings-cpp), so no native serial addon is ever
// loaded (serial sticks connect via the house service's serial bridge); any other native addon fails the build.
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);
const pkgDir = resolve(dirname(thisFile), '..');
const repoRoot = resolve(pkgDir, '../..');
const serialportStubPath = resolve(pkgDir, 'stubs/serialport-bindings-cpp/index.cjs');

export function loadEsbuild() {
  for (const manifest of [
    resolve(pkgDir, 'package.json'),
    resolve(repoRoot, 'scripts/package/package.json'),
    resolve(repoRoot, 'apps/widget/package.json'),
  ]) {
    try {
      return createRequire(manifest)('esbuild');
    } catch {
      // Try the next workspace package that pins esbuild.
    }
  }
  throw new Error('Could not resolve esbuild from workspace packages.');
}

/**
 * Aliases `serialport` and `@serialport/bindings-cpp` (including deep subpaths) to the stand-in that lists no ports and
 * refuses to open one, so libraries such as zigbee-herdsman and zwave-js never try to load a native serial addon.
 */
export function createSerialportStubPlugin() {
  return {
    name: 'whombat-serialport-stub',
    setup(build) {
      build.onResolve({ filter: /^(serialport|@serialport\/bindings-cpp)(\/.*)?$/ }, () => ({
        path: serialportStubPath,
      }));
    },
  };
}

/**
 * Stands in for Bun's built-in modules (`bun:sqlite`), which matter.js's storage imports only when it runs on Bun.
 * The house service runs on Node, so that branch never runs; an external `bun:` import would stop the bundle loading.
 */
export function createBunStubPlugin() {
  return {
    name: 'whombat-bun-stub',
    setup(build) {
      build.onResolve({ filter: /^bun:/ }, (args) => ({ path: args.path, namespace: 'whombat-bun-stub' }));
      build.onLoad({ filter: /.*/, namespace: 'whombat-bun-stub' }, () => ({
        contents: [
          "const message = 'Bun modules are not available in @whombat/house.';",
          'export class Database { constructor() { throw new Error(message); } }',
          'export const constants = {};',
        ].join('\n'),
        loader: 'js',
      }));
    },
  };
}

/**
 * Refuses native addons: the box runs the house service with Node alone, so a `.node` file or a loader for one
 * (`node-gyp-build`, `bindings`) fails the build here instead of the program on the box.
 */
export function createNoNativeAddonPlugin() {
  return {
    name: 'whombat-no-native-addons',
    setup(build) {
      build.onResolve({ filter: /(^(node-gyp-build|bindings)(\/.*)?$)|\.node$/ }, (args) => ({
        errors: [
          {
            text: `Native addons can't run in the house service: "${args.path}" (imported from ${args.importer || 'the entry'}).`,
          },
        ],
      }));
    },
  };
}

/** The plugins every bundle of the house service's code uses (the service itself, `network.mjs`). */
export function houseBundlePlugins() {
  return [createSerialportStubPlugin(), createBunStubPlugin(), createNoNativeAddonPlugin()];
}

const BANNER = [
  "import { createRequire as __wbCreateRequire } from 'node:module';",
  'const require = __wbCreateRequire(import.meta.url);',
].join('\n');

export async function buildHouseBundle(options = {}) {
  const esbuild = loadEsbuild();
  const outfile = options.outfile ? resolve(options.outfile) : resolve(pkgDir, 'dist/main.js');
  const entryPoints = options.entryPoints ?? ['src/main.ts'];
  return esbuild.build({
    absWorkingDir: options.absWorkingDir ?? pkgDir,
    entryPoints,
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    external: ['node:*'],
    plugins: houseBundlePlugins(),
    banner: { js: BANNER },
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'warning',
  });
}

if (process.argv[1] && resolve(process.argv[1]) === thisFile) {
  const outfile = process.argv[2] ? resolve(process.argv[2]) : resolve(pkgDir, 'dist/main.js');
  await buildHouseBundle({ outfile });
}
