import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Tests that start a TypeScript file as a child process of its own bundle it first and run the bundle on plain Node.
//
// `node --import tsx <file>` transpiles the file's whole import graph in the child on every start: over a second on
// an idle machine and five or more with the cores busy, which made those tests slow and their start-up waits flaky.
// esbuild bundles the same graph once per worker in a fraction of a second, and the bundle starts in about a tenth
// of a second. A release ships its processes bundled the same way.

interface EsbuildLike {
  build(options: Record<string, unknown>): Promise<unknown>;
}

interface PluginBuild {
  onResolve: (filter: { filter: RegExp }, resolve: (args: { path: string }) => unknown) => void;
  onLoad: (filter: { filter: RegExp; namespace?: string }, load: (args: { path: string }) => unknown) => void;
}

// esbuild comes with tsx, which every package that runs tests can already resolve.
function loadEsbuild(): EsbuildLike {
  const fromHere = createRequire(import.meta.url);
  return createRequire(fromHere.resolve('tsx'))('esbuild') as EsbuildLike;
}

// What CommonJS dependencies inside an ES module bundle need at load: `require`, and their own file and folder.
const BANNER = [
  "import { createRequire as __tbCreateRequire } from 'node:module';",
  "import { fileURLToPath as __tbFileURLToPath } from 'node:url';",
  "import { dirname as __tbDirname } from 'node:path';",
  'const require = __tbCreateRequire(import.meta.url);',
  'const __tbModuleFile = __tbFileURLToPath(import.meta.url);',
  'const __tbModuleDir = __tbDirname(__tbModuleFile);',
].join('\n');

const LOADERS: Record<string, string> = {
  '.ts': 'ts',
  '.mts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js',
  '.mjs': 'js',
};

// Our own modules find files beside them through `import.meta.url` (skills, the pinned Claude Code). Each keeps its
// own source location in the bundle, so the child finds them where it would running from source.
const sourceUrls = {
  name: 'source-import-meta-url',
  setup(build: PluginBuild) {
    build.onLoad({ filter: /\.(m?ts|tsx|m?js)$/ }, ({ path }) => {
      if (path.includes('/node_modules/')) return undefined;
      const text = readFileSync(path, 'utf8');
      if (!text.includes('import.meta.url')) return undefined;
      return {
        contents: text.replaceAll('import.meta.url', JSON.stringify(pathToFileURL(path).href)),
        loader: LOADERS[extname(path)],
      };
    });
  },
};

// Modules replaced by the given source: what a bundle doesn't need, such as a loader the entry registers for itself.
function stubbed(stubs: Record<string, string>) {
  const names = Object.keys(stubs);
  return {
    name: 'stubs',
    setup(build: PluginBuild) {
      if (!names.length) return;
      const literal = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const filter = new RegExp(`^(${names.map(literal).join('|')})$`);
      build.onResolve({ filter }, ({ path }) => ({ path, namespace: 'stub' }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, ({ path }) => ({
        contents: stubs[path],
        loader: 'js',
      }));
    },
  };
}

const bundles = new Map<string, Promise<string>>();

/**
 * Bundles `entry` (an absolute path) into one ES module in this run's temporary folder and returns its path. `stubs`
 * replaces modules by name with the given source.
 */
export function bundleForTest(entry: string, stubs: Record<string, string> = {}): Promise<string> {
  // Some files give their children a private TMPDIR and remove it before the worker runs its next file.
  const root = process.env.WHOMBAT_TEST_TMP_ROOT ?? tmpdir();
  const key = JSON.stringify([root, entry, stubs]);
  let bundle = bundles.get(key);
  if (!bundle) {
    const outfile = join(mkdtempSync(join(root, 'wb-bundle-')), `${basename(entry, extname(entry))}.mjs`);
    bundle = loadEsbuild()
      .build({
        entryPoints: [entry],
        outfile,
        bundle: true,
        platform: 'node',
        target: 'node24',
        format: 'esm',
        banner: { js: BANNER },
        define: { __filename: '__tbModuleFile', __dirname: '__tbModuleDir' },
        plugins: [stubbed(stubs), sourceUrls],
        logLevel: 'error',
      })
      .then(() => outfile)
      .catch((error: unknown) => {
        bundles.delete(key);
        throw error;
      });
    bundles.set(key, bundle);
  }
  return bundle;
}
