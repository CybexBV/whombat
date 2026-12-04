/**
 * What every Vitest config here shares: on a developer's machine Vitest keeps the modules it transformed between runs
 * (`fsModuleCache`, in `node_modules/.vitest-cache`), so a run transforms only what changed. CI (`CI=true`) transforms
 * everything afresh: its machines start empty, and a check there must not depend on an earlier run. A `fast-test` run
 * on the build server is told a folder that stays between its runs (`FAST_TEST_CACHE_DIR`) and keeps them there: its checkout
 * is new every time, and transforming was up to a third of the suite's time. There each lockfile gets a folder of its
 * own: the full check's parts run side by side, and when a branch's lockfile differs from the last run's, Vitest empties
 * the folder in both at once and one crashes on the other's half-written files. Vitest never empties a folder it finds
 * new, so a folder per lockfile is never emptied; a folder no run used for three days is removed.
 *
 * Under `fast-test` (`FAST_TEST=1`) a failing test runs once more by itself before it counts as failing, so the step
 * around it doesn't run the whole suite twice. A test that passed only on that retry is named at the end of the run
 * (`scripts/vitest-retried/retried.ts`), so a flaky test doesn't hide behind it.
 *
 * Vitest's own key is a module's path and content, `NODE_ENV`, the config files and the plugin names, and a change to
 * the installed lockfile clears the whole cache. It misses where an import resolves to (a workspace package's `exports`
 * naming another file: the importer's cached code keeps the old path) and files a config loads itself (the mobile
 * config's SVG helper), so the key below adds those, with the TypeScript settings the transform reads.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vitest/config';
import { RetriedTests } from './vitest-retried/retried.js';

/** A developer's machine: CI's machines set `CI=true`. */
export const LOCAL_RUN = process.env.CI !== 'true';

/** A folder that outlives the run on a machine whose checkout doesn't (fast-test's runs on the build server). */
export const KEPT_CACHE = process.env.FAST_TEST_CACHE_DIR;

/** fast-test's steps: a failing test runs once more by itself. */
const UNDER_FAST_TEST = process.env.FAST_TEST === '1';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Files a config reads itself, outside Vite's module graph. */
const LOADED_BY_CONFIGS = ['apps/mobile/preview-runtime.cjs'];

/** The package.json fields that decide which file an import of the package resolves to (not its version). */
const RESOLVE_FIELDS = ['exports', 'imports', 'main', 'module', 'browser', 'type'] as const;

const read = (file: string) => (existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), 'utf8') : '');

/** The root and the workspace's package directories, as `pnpm-workspace.yaml` lists them. */
function workspaceDirs(): string[] {
  const block = /^packages:\n((?:[ \t]+-.*\n)+)/m.exec(read('pnpm-workspace.yaml'))?.[1] ?? '';
  const patterns = [...block.matchAll(/^[ \t]+-[ \t]*['"]?([^'"\s#]+)/gm)].map((m) => m[1] ?? '');
  const dirs = patterns.flatMap((pattern) => {
    if (!pattern.endsWith('/*')) return [pattern];
    const parent = pattern.slice(0, -2);
    return readdirSync(join(ROOT, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`);
  });
  return ['.', ...dirs.sort()].filter((dir) => existsSync(join(ROOT, dir, 'package.json')));
}

function resolveKey(): string {
  const hash = createHash('sha1');
  for (const dir of workspaceDirs()) {
    const pkg = JSON.parse(read(`${dir}/package.json`)) as Record<string, unknown>;
    hash.update(`${dir}\0${JSON.stringify(RESOLVE_FIELDS.map((field) => pkg[field] ?? null))}\0`);
    hash.update(`${read(`${dir}/tsconfig.json`)}\0`);
  }
  for (const file of ['tsconfig.base.json', ...LOADED_BY_CONFIGS]) hash.update(`${file}\0${read(file)}\0`);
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
    if (!UNDER_FAST_TEST || withRetriedReporter.has(vitest)) return;
    withRetriedReporter.add(vitest);
    vitest.config.reporters.push(new RetriedTests());
  },
};

/** How long a kept cache folder no run used stays on the build server. */
const KEPT_CACHE_UNUSED_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * The build server's cache folder for this checkout's lockfile, marked as used now; folders of other lockfiles that no
 * run used for three days go (and the single folder every lockfile shared before).
 */
function keptCacheFolder(kept: string): string {
  const lock = createHash('sha1').update(read('pnpm-lock.yaml')).digest('hex').slice(0, 16);
  const parent = join(kept, 'vitest-by-lockfile');
  const own = join(parent, lock);
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, '.used'), `${Date.now()}\n`);
  const cutoff = Date.now() - KEPT_CACHE_UNUSED_MS;
  const unused = (stamp: string) => {
    try {
      return statSync(stamp).mtimeMs < cutoff;
    } catch {
      return false;
    }
  };
  // Another run may be removing the same folder: whatever is already gone is fine.
  const remove = (dir: string) => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  };
  for (const name of readdirSync(parent)) {
    if (name !== lock && unused(join(parent, name, '.used'))) remove(join(parent, name));
  }
  if (unused(join(kept, 'vitest', '_metadata.json'))) remove(join(kept, 'vitest'));
  return own;
}

/** `config`, keeping its transformed modules between runs, and retrying a failing test once under fast-test. */
export function withModuleCache<T extends { plugins?: unknown[]; test?: object }>(config: T): T {
  const retry = UNDER_FAST_TEST ? { retry: 1 } : {};
  const plugins = [...(config.plugins ?? []), retriedTests];
  if (!LOCAL_RUN && !KEPT_CACHE) return { ...config, plugins, test: { ...config.test, ...retry } };
  return {
    ...config,
    plugins: [...plugins, moduleCacheKey],
    test: {
      ...config.test,
      ...retry,
      fsModuleCache: true,
      ...(KEPT_CACHE ? { fsModuleCachePath: keptCacheFolder(KEPT_CACHE) } : {}),
    },
  };
}
