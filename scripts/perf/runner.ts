/**
 * Production-faithful benchmark runner (v2.1):
 * 1. Bundles `scripts/perf/bench-worker.ts` via esbuild matching `scripts/package/src/build.ts`
 *    (`platform: 'node'`, `target: 'node24'`, `format: 'esm'`, NO `keepNames` — eliminating `tsx` `__name` distortion)
 *    into a private per-run `mkdtempSync` directory cleaned up on exit.
 * 2. Supports optional `--baseline-bundle <path>` when comparing two separate bundles, or isolated
 *    fresh-process execution per `(benchmarkId, variant)` pinned to a single CCD (`taskset -c 0-7`).
 * 3. Runs ABBA interleaved multi-process comparisons with paired-block hierarchical bootstrap 95% CIs,
 *    per-process medians, true Node 24 GC% / GC-ms-per-op, heap deltas, and full environment metadata.
 *
 * Usage:
 *   pnpm exec tsx scripts/perf/runner.ts [--only <id,...>] [--group <name>] [--runs <n>] [--compare] [--json <file>] [--no-pin]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BenchmarkSpec, VariantName, WorkerResult } from './bench-worker.ts';
import { BENCHMARK_SPECS } from './bench-worker.ts';
import {
  type BenchStats,
  bootstrapPairedProcessCI,
  collectEnvMetadata,
  formatDuration,
  mergeBenchRuns,
  type SpeedupCI,
} from './harness.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const BANNER = [
  "import { createRequire as __wbCreateRequire } from 'node:module';",
  "import { fileURLToPath as __wbFileURLToPath } from 'node:url';",
  "import { dirname as __wbDirname } from 'node:path';",
  'const require = __wbCreateRequire(import.meta.url);',
  'const __wbModuleFile = __wbFileURLToPath(import.meta.url);',
  'const __wbModuleDir = __wbDirname(__wbModuleFile);',
].join('\n');

interface BuiltBundle {
  dir: string;
  path: string;
  sha: string;
  cleanup: () => void;
}

function buildWorkerBundle(): BuiltBundle {
  const dir = mkdtempSync(join(tmpdir(), 'whombat-perf-bundle-'));
  const bundlePath = join(dir, 'worker.mjs');
  const migLink = join(dir, 'migrations');
  if (!existsSync(migLink)) {
    symlinkSync(join(REPO_ROOT, 'apps/server/src/db/migrations'), migLink);
  }
  const esbuildBin = join(REPO_ROOT, 'scripts/package/node_modules/.bin/esbuild');
  execFileSync(
    esbuildBin,
    [
      'scripts/perf/bench-worker.ts',
      '--bundle',
      '--platform=node',
      '--target=node24',
      '--format=esm',
      '--charset=utf8',
      '--legal-comments=none',
      '--external:node-pty',
      '--external:@1password/sdk',
      '--external:@1password/sdk-core',
      '--external:@anthropic-ai/claude-code-*',
      `--banner:js=${BANNER}`,
      '--define:__filename=__wbModuleFile',
      '--define:__dirname=__wbModuleDir',
      `--outfile=${bundlePath}`,
    ],
    { cwd: REPO_ROOT, stdio: 'pipe' },
  );
  const bytes = readFileSync(bundlePath);
  const sha = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  return {
    dir,
    path: bundlePath,
    sha,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function detectPinCpus(disablePin: boolean): string | null {
  if (disablePin) return null;
  try {
    execFileSync('which', ['taskset'], { stdio: 'pipe' });
    return '0-7';
  } catch {
    return null;
  }
}

function runWorkerOnce(
  bundlePath: string,
  id: string,
  variant: VariantName,
  pinCpus: string | null,
): WorkerResult {
  const nodeArgs = ['--expose-gc', bundlePath, '--id', id, '--variant', variant];
  const cmd = pinCpus ? 'taskset' : process.execPath;
  const args = pinCpus ? ['-c', pinCpus, process.execPath, ...nodeArgs] : nodeArgs;
  const stdout = execFileSync(cmd, args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: process.env,
  });
  const marker = '__PERF_RESULT__';
  const line = stdout
    .split('\n')
    .reverse()
    .find((l) => l.startsWith(marker));
  if (!line) throw new Error(`Worker produced no result marker for ${id} (${variant}):\n${stdout}`);
  return JSON.parse(line.slice(marker.length)) as WorkerResult;
}

export interface BaselineReportEntry {
  spec: BenchmarkSpec;
  stats: BenchStats;
  notes: string;
  processRuns: number;
}

export interface CompareReportEntry {
  spec: BenchmarkSpec;
  baseline: BenchStats;
  candidate: BenchStats;
  ci: SpeedupCI;
  notes: string;
  processRuns: number;
}

async function main() {
  const args = process.argv.slice(2);
  const onlyIdx = args.indexOf('--only');
  const onlySet = onlyIdx >= 0 ? new Set((args[onlyIdx + 1] ?? '').split(',').filter(Boolean)) : null;
  const groupIdx = args.indexOf('--group');
  const groupFilter = groupIdx >= 0 ? args[groupIdx + 1] : null;
  const runsIdx = args.indexOf('--runs');
  const processRuns = Math.max(1, Number(runsIdx >= 0 ? args[runsIdx + 1] : 2));
  const jsonIdx = args.indexOf('--json');
  const jsonOut = jsonIdx >= 0 ? args[jsonIdx + 1] : null;
  const baselineBundleIdx = args.indexOf('--baseline-bundle');
  const baselineBundleOverride = baselineBundleIdx >= 0 ? (args[baselineBundleIdx + 1] ?? null) : null;
  const disablePin = args.includes('--no-pin');
  const compareMode = args.includes('--compare');

  const bundle = buildWorkerBundle();
  try {
    const baselineBundlePath = baselineBundleOverride ?? bundle.path;
    const pinCpus = detectPinCpus(disablePin);
    const env = collectEnvMetadata(pinCpus, bundle.sha);

    const specs = BENCHMARK_SPECS.filter(
      (s) => (!onlySet || onlySet.has(s.id)) && (!groupFilter || s.pathGroup === groupFilter),
    );
    console.log(
      `Whombat Perf Runner v2.1 · mode=${compareMode ? 'ABBA-compare' : 'baseline'} · bundle=${bundle.sha} · node=${env.nodeVersion} · cpus=${pinCpus ?? 'unpinned'} · pgfs=${env.pgFsType ?? 'n/a'} · runs=${processRuns} · benchmarks=${specs.length}`,
    );

    if (!compareMode) {
      const entries: BaselineReportEntry[] = [];
      for (const spec of specs) {
        const runs: WorkerResult[] = [];
        for (let r = 0; r < processRuns; r++) {
          runs.push(runWorkerOnce(baselineBundlePath, spec.id, 'baseline', pinCpus));
        }
        const merged = mergeBenchRuns(
          spec.id,
          runs.map((r) => r.stats),
        );
        const notes = runs[0]?.notes ?? '';
        entries.push({ spec, stats: merged, notes, processRuns });
        console.log(
          `${spec.id.padEnd(30)} median=${formatDuration(merged.medianMs).padStart(10)}  p95=${formatDuration(merged.p95Ms).padStart(10)}  rsd=${merged.rsdPct.toFixed(1).padStart(5)}%  gc=${merged.gcPct.toFixed(1).padStart(4)}% (${formatDuration(merged.gcMsPerOp)}/op)  (${notes})`,
        );
      }
      if (jsonOut) {
        writeFileSync(jsonOut, `${JSON.stringify({ env, entries }, null, 2)}\n`);
      }
      return;
    }

    // Interleaved ABBA multi-process comparison per benchmark with paired-block hierarchical bootstrap.
    const entries: CompareReportEntry[] = [];
    for (const spec of specs) {
      const baseRuns: WorkerResult[] = [];
      const candRuns: WorkerResult[] = [];
      for (let r = 0; r < processRuns; r++) {
        const order: VariantName[] = r % 2 === 0 ? ['baseline', 'candidate'] : ['candidate', 'baseline'];
        for (const variant of order) {
          const targetBundle = variant === 'baseline' ? baselineBundlePath : bundle.path;
          const res = runWorkerOnce(targetBundle, spec.id, variant, pinCpus);
          if (variant === 'baseline') baseRuns.push(res);
          else candRuns.push(res);
        }
      }
      const baseStatsList = baseRuns.map((r) => r.stats);
      const candStatsList = candRuns.map((r) => r.stats);
      const baseline = mergeBenchRuns(`${spec.id}:baseline`, baseStatsList);
      const candidate = mergeBenchRuns(`${spec.id}:candidate`, candStatsList);
      const ci = bootstrapPairedProcessCI(baseStatsList, candStatsList);
      const notes = candRuns[0]?.notes || baseRuns[0]?.notes || '';
      entries.push({ spec, baseline, candidate, ci, notes, processRuns });
      const flag = ci.regression ? 'REGRESSION' : ci.noisy ? 'NOISY' : ci.significant ? 'WIN' : 'FLAT';
      console.log(
        `${spec.id.padEnd(30)} base=${formatDuration(baseline.medianMs).padStart(10)}  cand=${formatDuration(candidate.medianMs).padStart(10)}  ${ci.ratio.toFixed(2).padStart(7)}x [${ci.ciLow.toFixed(2)}x..${ci.ciHigh.toFixed(2)}x] ${flag.padEnd(10)} gc:${baseline.gcPct.toFixed(1)}%->${candidate.gcPct.toFixed(1)}% (${notes})`,
      );
    }
    if (jsonOut) {
      writeFileSync(jsonOut, `${JSON.stringify({ env, entries }, null, 2)}\n`);
    }
  } finally {
    bundle.cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
