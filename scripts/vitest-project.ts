/**
 * What every Vitest config here shares: on a developer's machine Vitest keeps the modules it transformed between runs
 * (`fsModuleCache`, in `node_modules/.vitest-cache`), so a run transforms only what changed. CI (`CI=true`) transforms
 * everything afresh: its machines start empty, and a check there must not depend on an earlier run. A `fast-test` run
 * on the build server is told a folder that stays between its runs (`FAST_TEST_CACHE_DIR`) and keeps them there: its checkout
 * is new every time, and transforming was up to a third of the suite's time.
 *
 * Under `fast-test` (`FAST_TEST=1`) a failing test runs once more by itself before it counts as failing, so the step
 * around it doesn't run the whole suite twice. Public CI on GitHub does the same, so `main` doesn't turn red for a
 * test fast-test passed when it landed. A test that passed only on that retry is named at the end of the run
 * (`scripts/vitest-retried/retried.ts`, a warning on the run's page under GitHub Actions), so a flaky test doesn't hide
 * behind it.
 *
 * Vitest's own key is a module's path and content, `NODE_ENV`, the config files and the plugin names. It misses where
 * an import resolves to: a workspace package's `exports` naming another file, or a dependency at another version (its
 * folder holds the version, and the importer's cached code keeps the old path). It also misses files a config loads
 * itself (the mobile config's SVG helper). So the key below adds those, the installed lockfile, and the TypeScript
 * settings the transform reads. Vitest does empty a cache when the lockfile changed, but it notes the lockfile in the
 * checkout, which is new for every run on the build server, and there branches with other lockfiles share the folder.
 */
import { createHash } from 'node:crypto';
import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configDefaults, type Plugin } from 'vitest/config';
import { RetriedTests } from './vitest-retried/retried.js';

/** A developer's machine: CI's machines set `CI=true`. */
export const LOCAL_RUN = process.env.CI !== 'true';

/** A folder that outlives the run on a machine whose checkout doesn't (fast-test's runs on the build server). */
export const KEPT_CACHE = process.env.FAST_TEST_CACHE_DIR;

/** fast-test's steps and public CI on GitHub: a failing test runs once more by itself. */
const RETRY_ONCE = process.env.FAST_TEST === '1' || process.env.GITHUB_ACTIONS === 'true';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Files a config reads itself, outside Vite's module graph. */
const LOADED_BY_CONFIGS = ['apps/mobile/preview-runtime.cjs'];

/** The package.json fields that decide which file an import of the package resolves to (not its version). */
const RESOLVE_FIELDS = ['exports', 'imports', 'main', 'module', 'browser', 'type'] as const;

/** What is installed, as pnpm records it. */
const INSTALLED = 'node_modules/.pnpm/lock.yaml';

const read = (root: string, file: string) =>
  existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : '';

/** The root and the workspace's package directories, as `pnpm-workspace.yaml` lists them. */
function workspaceDirs(root: string): string[] {
  const block = /^packages:\n((?:[ \t]+-.*\n)+)/m.exec(read(root, 'pnpm-workspace.yaml'))?.[1] ?? '';
  const patterns = [...block.matchAll(/^[ \t]+-[ \t]*['"]?([^'"\s#]+)/gm)].map((m) => m[1] ?? '');
  const dirs = patterns.flatMap((pattern) => {
    if (!pattern.endsWith('/*')) return [pattern];
    const parent = pattern.slice(0, -2);
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`);
  });
  return ['.', ...dirs.sort()].filter((dir) => existsSync(join(root, dir, 'package.json')));
}

/** What decides where the imports of the checkout at `root` resolve to, for the module cache's key. */
export function resolveKey(root = ROOT): string {
  const hash = createHash('sha1');
  for (const dir of workspaceDirs(root)) {
    const pkg = JSON.parse(read(root, `${dir}/package.json`)) as Record<string, unknown>;
    hash.update(`${dir}\0${JSON.stringify(RESOLVE_FIELDS.map((field) => pkg[field] ?? null))}\0`);
    hash.update(`${read(root, `${dir}/tsconfig.json`)}\0`);
  }
  for (const file of [INSTALLED, 'tsconfig.base.json', ...LOADED_BY_CONFIGS])
    hash.update(`${file}\0${read(root, file)}\0`);
  return hash.digest('hex');
}

// Every project's config adds the plugin, and each config file is bundled with its own copy of this module, but the
// key generators belong to the whole run: the first project registers one, through a registry all copies share.
const REGISTRY = Symbol.for('whombat.vitest.moduleCacheKey');
const shared = globalThis as { [REGISTRY]?: WeakSet<object> };
shared[REGISTRY] ??= new WeakSet();
const registered = shared[REGISTRY];

const moduleCacheKey: Plugin = {
  name: 'whombat-module-cache-key',
  configureVitest({ vitest, defineCacheKeyGenerator }) {
    if (registered.has(vitest)) return;
    registered.add(vitest);
    let key: string | undefined;
    // Read once per run, when Vitest first looks a module up.
    defineCacheKeyGenerator(() => {
      key ??= resolveKey();
      return key;
    });
  },
};

// Reporters belong to the whole run, not to a project, so the first project adds the one that names retried tests.
// Every config has the plugin, fast-test or not: Vitest's module cache key holds the plugin names.
const RETRIED = Symbol.for('whombat.vitest.retriedTests');
const sharedRetried = globalThis as { [RETRIED]?: WeakSet<object> };
sharedRetried[RETRIED] ??= new WeakSet();
const withRetriedReporter = sharedRetried[RETRIED];

const retriedTests: Plugin = {
  name: 'whombat-retried-tests',
  configureVitest({ vitest }) {
    if (!RETRY_ONCE || withRetriedReporter.has(vitest)) return;
    withRetriedReporter.add(vitest);
    vitest.config.reporters.push(new RetriedTests());
  },
};

/** `config`, keeping its transformed modules between runs, and retrying a failing test once under fast-test and in CI. */
export function withModuleCache<T extends { plugins?: unknown[]; test?: object }>(config: T): T {
  const retry = RETRY_ONCE ? { retry: 1 } : {};
  const plugins = [...(config.plugins ?? []), retriedTests];
  if (!LOCAL_RUN && !KEPT_CACHE) return { ...config, plugins, test: { ...config.test, ...retry } };
  // Give parallel Vitest suites in one build container separate cache dirs so a cache-key reset never races on rmdir.
  const projectName = (config.test as { name?: unknown } | undefined)?.name;
  const cacheSubdir =
    typeof projectName === 'string' && projectName.startsWith('@whombat/server:int')
      ? 'vitest-int'
      : 'vitest';
  const fsModuleCachePath =
    process.env.FAST_TEST_VITEST_CACHE || (KEPT_CACHE ? join(KEPT_CACHE, cacheSubdir) : undefined);
  return {
    ...config,
    plugins: [...plugins, moduleCacheKey],
    test: {
      ...config.test,
      ...retry,
      fsModuleCache: true,
      ...(fsModuleCachePath ? { fsModuleCachePath } : {}),
    },
  };
}

const MODULE_MOCK_RE = /\bvi\.(?:mock|doMock|unmock|resetModules)\s*\(/;
const SHARED_CLEANUP = fileURLToPath(new URL('./vitest-shared-cleanup.ts', import.meta.url));

interface SharedWorkersTestConfig {
  include?: string[];
  exclude?: string[];
  setupFiles?: string | string[];
  [key: string]: unknown;
}

/**
 * Runs a project's tests with `isolate: false` (sharing each worker's module graph across files) while automatically
 * placing any test file that calls `vi.mock`, `vi.doMock`, `vi.unmock` or `vi.resetModules` in a sibling `isolated`
 * project (`isolate: true`). Both siblings inherit the parent config, share one Vite server, and match
 * `--project <parent name>`.
 */
export function withSharedWorkers<T extends { test?: object }>(
  configUrl: string,
  config: T,
  options?: { extraIsolated?: readonly string[] },
): T {
  const test = (config.test ?? {}) as SharedWorkersTestConfig;
  const include = test.include ?? [];
  const exclude = test.exclude ?? [];
  const dir = dirname(fileURLToPath(configUrl));
  const extra = new Set(options?.extraIsolated ?? []);
  const found =
    include.length > 0
      ? globSync(include, {
          cwd: dir,
          exclude: ['**/node_modules/**', '**/.git/**', ...exclude],
        })
      : [];
  const isolatedFiles = found
    .filter((file) => {
      if (extra.has(file)) return true;
      try {
        return MODULE_MOCK_RE.test(readFileSync(join(dir, file), 'utf8'));
      } catch {
        return false;
      }
    })
    .sort();
  const baseSetup = test.setupFiles
    ? Array.isArray(test.setupFiles)
      ? test.setupFiles
      : [test.setupFiles]
    : [];
  const sharedSetup = [...baseSetup, SHARED_CLEANUP];

  if (isolatedFiles.length === 0) {
    return {
      ...config,
      test: {
        ...test,
        isolate: false,
        setupFiles: sharedSetup,
      },
    };
  }

  const { include: _include, exclude: _exclude, setupFiles: _setup, sequence, ...parentTest } = test;
  const baseSequence = (sequence ?? {}) as Record<string, unknown>;
  return {
    ...config,
    test: {
      ...parentTest,
      projects: [
        {
          extends: true,
          test: {
            name: 'shared',
            isolate: false,
            sequence: { ...baseSequence, groupOrder: 0 },
            include,
            exclude: [...configDefaults.exclude, ...exclude, ...isolatedFiles],
            setupFiles: sharedSetup,
          },
        },
        {
          extends: true,
          test: {
            name: 'isolated',
            isolate: true,
            sequence: { ...baseSequence, groupOrder: 1 },
            include: isolatedFiles,
            ...(baseSetup.length > 0 ? { setupFiles: baseSetup } : {}),
          },
        },
      ],
    },
  };
}
