/**
 * Resolves how the pod's supervisor (`pod-init.mjs`) launches the warm Digger engine process:
 * - explicit override via `WHOMBAT_DIGGER_ENTRY`;
 * - in a packaged runtime release: the self-contained `app/digger.mjs` bundle next to `app/runner.mjs`;
 * - in a development checkout (`pnpm dev`, Vitest): `packages/digger/src/main.ts` via `tsx` on the sandbox's Node,
 *   with the workspace packages and `node_modules` mounted read-only into the pod.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundledDiggerEngineFiles } from '@whombat/digger/readiness';

export const DIGGER_ENTRY_ENV = 'WHOMBAT_DIGGER_ENTRY';

/** Packaged Digger bundle placed beside `runner.mjs` and `pod-init.mjs` in `app/`. */
export const DIGGER_BUNDLE_PATH = fileURLToPath(new URL('./digger.mjs', import.meta.url));

/** Development source entry in a repository checkout. */
const DIGGER_DEV_ENTRY = fileURLToPath(new URL('../../../digger/src/main.ts', import.meta.url));

export interface PodDiggerConfig {
  /** Node binary to run Digger with (defaults to the pod's pinned Node). */
  node?: string;
  /** Arguments passed to Node before `--socket <path>`. */
  args: string[];
  /** Extra read-only host paths the pod sandbox must mount so Digger can load. */
  readable: string[];
  /** Extra read-only install roots the pod sandbox must mount. */
  installs: string[];
  /** True when running from the self-contained production bundle (`app/digger.mjs`). */
  bundled: boolean;
  /** Resolved entry file path (for diagnostics and availability checks). */
  entry: string;
  /**
   * Files the runner checks before it gives a bundled Digger turns (default: the entry). A release's bundle needs
   * Whombat's own skills beside it; a bundle named by `WHOMBAT_DIGGER_ENTRY` finds them where it was built from.
   */
  engineFiles?: string[];
}

function resolveTsxLoader(): string | null {
  try {
    const req = createRequire(import.meta.url);
    return req.resolve('tsx');
  } catch {
    return null;
  }
}

function devReadablePaths(entry: string): string[] {
  const repoRoot = resolve(dirname(entry), '../../..');
  const candidates = [
    join(repoRoot, 'packages', 'digger'),
    join(repoRoot, 'packages', 'core'),
    join(repoRoot, 'packages', 'agent-runtime'),
    join(repoRoot, 'node_modules'),
    join(repoRoot, 'package.json'),
    join(repoRoot, 'tsconfig.base.json'),
  ];
  return candidates.filter((p) => existsSync(p));
}

/** Young-generation cap passed directly to Node so idle pod engines keep a smaller V8 nursery. */
const DIGGER_NODE_FLAGS = ['--max-semi-space-size=4'] as const;

/**
 * Returns the pod launch config for Digger, or null when no runnable Digger entry exists on this host.
 */
export function resolveDiggerPodConfig(env: NodeJS.ProcessEnv = process.env): PodDiggerConfig | null {
  const override = env[DIGGER_ENTRY_ENV]?.trim();
  if (override) {
    if (!existsSync(override)) return null;
    if (override.endsWith('.ts')) {
      const loader = resolveTsxLoader();
      if (!loader) return null;
      return {
        args: [...DIGGER_NODE_FLAGS, '--import', loader, override],
        readable: [...new Set([dirname(override), ...devReadablePaths(override)])],
        installs: [],
        bundled: false,
        entry: override,
      };
    }
    return {
      args: [...DIGGER_NODE_FLAGS, override],
      readable: [dirname(override)],
      installs: [],
      bundled: true,
      entry: override,
    };
  }

  if (existsSync(DIGGER_BUNDLE_PATH)) {
    return {
      args: [...DIGGER_NODE_FLAGS, DIGGER_BUNDLE_PATH],
      readable: [dirname(DIGGER_BUNDLE_PATH)],
      installs: [],
      bundled: true,
      entry: DIGGER_BUNDLE_PATH,
      engineFiles: bundledDiggerEngineFiles(DIGGER_BUNDLE_PATH),
    };
  }

  if (existsSync(DIGGER_DEV_ENTRY)) {
    const loader = resolveTsxLoader();
    if (!loader) return null;
    return {
      args: [...DIGGER_NODE_FLAGS, '--import', loader, DIGGER_DEV_ENTRY],
      readable: devReadablePaths(DIGGER_DEV_ENTRY),
      installs: [],
      bundled: false,
      entry: DIGGER_DEV_ENTRY,
    };
  }

  return null;
}
