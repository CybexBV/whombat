// Bundles `@whombat/house` into a self-contained Node 24 ESM file (`dist/main.js`) that runs with `node dist/main.js`.
// Node 24 built-ins including `node:sqlite` stay external, and `serialport` / `@serialport/bindings-cpp` are aliased
// to a pure-JS stub so no native serial addon is ever loaded (serial sticks connect via `ctx.serialBridge()`); any other
// native addon fails the build.
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);
const pkgDir = resolve(dirname(thisFile), '..');
const repoRoot = resolve(pkgDir, '../..');
const serialportStubPath = resolve(pkgDir, 'src/net/serialport-stub.ts');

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
 * Aliases `serialport` and `@serialport/bindings-cpp` (including deep subpaths) to the throwing/empty stub so
 * libraries such as zigbee-herdsman and zwave-js never try to load a native serial addon.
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
    plugins: [createSerialportStubPlugin(), createNoNativeAddonPlugin()],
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
