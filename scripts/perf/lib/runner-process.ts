/**
 * Bundles benchmark worker scripts with esbuild (matching production Node 24 ESM bundles)
 * and executes variants in fresh, isolated child processes across randomized ABBA / BAAB blocks
 * with `NODE_ENV=production --expose-gc` so V8 IC state, module caches, and GC never bleed across variants.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { SampleStats } from './harness.ts';
import { compareProcessMedians, quantile } from './harness.ts';
import { SeededRng } from './prng.ts';

const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(import.meta.dirname, '../../..');

interface EsbuildLike {
  build(options: Record<string, unknown>): Promise<unknown>;
}

interface PluginBuild {
  onResolve: (filter: { filter: RegExp }, resolve: (args: { path: string }) => unknown) => void;
  onLoad: (filter: { filter: RegExp; namespace?: string }, load: (args: { path: string }) => unknown) => void;
}

function loadEsbuild(): EsbuildLike {
  const fromHere = createRequire(import.meta.url);
  return createRequire(fromHere.resolve('tsx'))('esbuild') as EsbuildLike;
}

const BANNER = [
  "import { createRequire as __pfCreateRequire } from 'node:module';",
  "import { fileURLToPath as __pfFileURLToPath } from 'node:url';",
  "import { dirname as __pfDirname } from 'node:path';",
  'const require = __pfCreateRequire(import.meta.url);',
  'const __pfModuleFile = __pfFileURLToPath(import.meta.url);',
  'const __pfModuleDir = __pfDirname(__pfModuleFile);',
].join('\n');

const LOADERS: Record<string, string> = {
  '.ts': 'ts',
  '.mts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js',
  '.mjs': 'js',
};

const WORKSPACE_NODE_PATHS = [
  join(REPO_ROOT, 'apps/server/node_modules'),
  join(REPO_ROOT, 'packages/client/node_modules'),
  join(REPO_ROOT, 'packages/protocol/node_modules'),
  join(REPO_ROOT, 'packages/secure-channel/node_modules'),
  join(REPO_ROOT, 'packages/digger/node_modules'),
  join(REPO_ROOT, 'packages/core/node_modules'),
  join(REPO_ROOT, 'apps/agent-net/node_modules'),
  join(REPO_ROOT, 'node_modules'),
];

const sourceUrlsPlugin = {
  name: 'source-import-meta-url',
  setup(build: PluginBuild) {
    build.onLoad({ filter: /\.(m?ts|tsx|m?js)$/ }, ({ path }) => {
      if (path.includes('/node_modules/')) return undefined;
      const text = readFileSync(path, 'utf8');
      if (
        !text.includes('import.meta.url') &&
        !text.includes('import.meta.dirname') &&
        !text.includes('import.meta.filename')
      ) {
        return undefined;
      }
      const dir = resolve(path, '..');
      const rewritten = text
        .replaceAll('import.meta.url', JSON.stringify(pathToFileURL(path).href))
        .replaceAll('import.meta.dirname', JSON.stringify(dir))
        .replaceAll('import.meta.filename', JSON.stringify(path));
      return {
        contents: rewritten,
        loader: LOADERS[extname(path)],
      };
    });
  },
};

export interface BundledWorker {
  bundlePath: string;
  cleanup: () => void;
}

/** Bundles a TypeScript worker into a standalone Node 24 ESM .mjs file in a disposable temp folder. */
export async function bundleWorker(entryPath: string): Promise<BundledWorker> {
  const dir = mkdtempSync(join(tmpdir(), 'wb-perf-bundle-'));
  const outfile = join(dir, `${basename(entryPath, extname(entryPath))}.mjs`);
  await loadEsbuild().build({
    entryPoints: [resolve(entryPath)],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    nodePaths: WORKSPACE_NODE_PATHS,
    banner: { js: BANNER },
    define: {
      __filename: '__pfModuleFile',
      __dirname: '__pfModuleDir',
    },
    external: ['node-pty', '@1password/sdk', '@1password/sdk-core', '@anthropic-ai/claude-code'],
    plugins: [sourceUrlsPlugin],
    logLevel: 'error',
  });
  return {
    bundlePath: outfile,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export interface WorkerPayload {
  variant: string;
  workload: string;
  stats: SampleStats;
  extra?: Record<string, unknown>;
}

/** Runs a bundled worker once in a fresh Node 24 process with NODE_ENV=production and --expose-gc. */
export async function runWorkerProcess(
  bundlePath: string,
  args: readonly string[],
  envExtra: Record<string, string> = {},
  timeoutMs = 180_000,
): Promise<WorkerPayload[]> {
  const { stdout } = await execFileAsync(process.execPath, ['--expose-gc', bundlePath, ...args], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ...envExtra,
    },
    maxBuffer: 32 * 1024 * 1024,
    timeout: timeoutMs,
  });
  const marker = '__PERF_JSON__';
  const idx = stdout.lastIndexOf(marker);
  if (idx === -1) {
    throw new Error(`Worker did not emit ${marker}:\n${stdout.slice(0, 2000)}`);
  }
  return JSON.parse(stdout.slice(idx + marker.length).trim()) as WorkerPayload[];
}

export interface AbbaSummary {
  workload: string;
  baselineVariant: string;
  candidateVariant: string;
  rounds: number;
  processesPerVariant: number;
  noiseFloorRatio: number;
  baselineRoundMediansMs: number[];
  candidateRoundMediansMs: number[];
  baseline: SampleStats;
  candidate: SampleStats;
  speedupMedian: number;
  speedupP95: number;
  speedupCi95Low: number;
  speedupCi95High: number;
  exceedsNoiseFloor: boolean;
  baselineExtra?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

export interface CandidateObservation {
  variant: string;
  workload: string;
  rounds: number;
  processes: number;
  roundMediansMs: number[];
  stats: SampleStats;
  extra?: Record<string, unknown>;
}

export interface MultiVariantAbbaResult {
  comparisons: AbbaSummary[];
  candidateObservations: CandidateObservation[];
}

export interface AbbaOptions {
  /** Number of independent ABBA/BAAB rounds (default 5 -> 10 baseline + 10 candidate fresh processes). */
  rounds?: number;
  /** Deterministic seed for randomizing ABBA vs BAAB block order across rounds. */
  seed?: number;
  extraArgs?: readonly string[];
  envExtra?: Record<string, string>;
  timeoutMs?: number;
}

function mergeProcessStats(runs: readonly SampleStats[]): SampleStats {
  const pooled: number[] = [];
  let totalOps = 0;
  let totalTimedMs = 0;
  let gcCount = 0;
  let gcDurationMs = 0;
  let peakRssBytes = 0;
  let maxRssBytes = 0;
  let retainedSum = 0;
  let coldSum = 0;
  for (const r of runs) {
    for (const s of r.samplesMs) pooled.push(s);
    totalOps += r.totalOps;
    totalTimedMs += r.totalTimedMs;
    gcCount += r.gc.count;
    gcDurationMs += r.gc.durationMs;
    if (r.peakRssBytes > peakRssBytes) peakRssBytes = r.peakRssBytes;
    if (r.processMaxRssBytes > maxRssBytes) maxRssBytes = r.processMaxRssBytes;
    retainedSum += r.retainedHeapDeltaBytes;
    coldSum += r.coldFirstMs;
  }
  const sorted = [...pooled].sort((a, b) => a - b);
  const med = quantile(sorted, 0.5);
  const p95 = quantile(sorted, 0.95);
  const p99 = quantile(sorted, 0.99);
  const q25 = quantile(sorted, 0.25);
  const q75 = quantile(sorted, 0.75);
  const iqr = q75 - q25;
  const mean = sorted.length > 0 ? sorted.reduce((acc, v) => acc + v, 0) / sorted.length : 0;
  const opsPerSec = totalTimedMs > 0 ? (totalOps * 1000) / totalTimedMs : Number.POSITIVE_INFINITY;
  const first = runs[0] as SampleStats;
  return {
    ...first,
    count: sorted.length,
    totalOps,
    totalTimedMs,
    coldFirstMs: coldSum / runs.length,
    minMs: sorted[0] ?? 0,
    medianMs: med,
    meanMs: mean,
    p95Ms: p95,
    p99Ms: p99,
    p99Valid: sorted.length >= 100,
    maxMs: sorted[sorted.length - 1] ?? 0,
    iqrMs: iqr,
    iqrRatio: med > 0 ? iqr / med : 0,
    opsPerSec,
    ...(first.unitsPerSec !== undefined && first.opsPerSec > 0
      ? { unitsPerSec: opsPerSec * (first.unitsPerSec / first.opsPerSec) }
      : {}),
    samplesMs: pooled,
    gc: { count: gcCount, durationMs: gcDurationMs },
    retainedHeapDeltaBytes: Math.round(retainedSum / runs.length),
    peakRssBytes,
    processMaxRssBytes: maxRssBytes,
  };
}

/**
 * Executes baseline (`A`) and one or more candidates (`B1..Bk`) across `rounds` randomized
 * palindromic blocks (`A, B1..Bk, Bk..B1, A` or reversed `B1..Bk, A, A, Bk..B1`) in fresh processes.
 * - Every round runs baseline twice (measuring exact A-vs-A noise floor and canceling drift).
 * - Every candidate runs twice per round in symmetric positions and is bootstrapped over
 *   independent paired per-round process medians.
 */
export async function runMultiVariantAbbaFull(
  bundlePath: string,
  baselineVariant: string,
  candidateVariants: readonly string[],
  options: AbbaOptions = {},
): Promise<MultiVariantAbbaResult> {
  if (candidateVariants.length === 0) return { comparisons: [], candidateObservations: [] };
  const rounds = Math.max(1, options.rounds ?? 5);
  const rng = new SeededRng(options.seed ?? 0xa88a2026);
  const extraArgs = options.extraArgs ?? [];
  const envExtra = options.envExtra ?? {};
  const timeoutMs = options.timeoutMs ?? 180_000;

  interface VariantSlot {
    aRuns: SampleStats[];
    bRuns: SampleStats[];
    aRoundMedians: number[];
    bRoundMedians: number[];
    aaRatios: number[];
    baselineExtra?: Record<string, unknown>;
    extra?: Record<string, unknown>;
  }

  interface CandOnlySlot {
    runs: SampleStats[];
    roundMedians: number[];
    extra?: Record<string, unknown>;
  }

  const byCandidate = new Map<string, Map<string, VariantSlot>>();
  const candOnly = new Map<string, Map<string, CandOnlySlot>>();
  for (const c of candidateVariants) {
    byCandidate.set(c, new Map());
    candOnly.set(c, new Map());
  }

  for (let r = 0; r < rounds; r++) {
    // Deterministically permute candidate order per round, then form a symmetric palindrome.
    const perm = [...candidateVariants];
    for (let i = perm.length - 1; i > 0; i--) {
      const j = rng.u32() % (i + 1);
      const tmp = perm[i] as string;
      perm[i] = perm[j] as string;
      perm[j] = tmp;
    }
    const rev = [...perm].reverse();
    const reversed = (rng.u32() & 1) === 1;
    const order = reversed
      ? [...perm, baselineVariant, baselineVariant, ...rev]
      : [baselineVariant, ...perm, ...rev, baselineVariant];

    const roundRuns = new Map<string, Map<string, SampleStats[]>>();
    const roundExtra = new Map<string, Map<string, Record<string, unknown> | undefined>>();
    for (const v of [baselineVariant, ...candidateVariants]) {
      roundRuns.set(v, new Map());
      roundExtra.set(v, new Map());
    }

    for (const variant of order) {
      const rows = await runWorkerProcess(
        bundlePath,
        ['--variant', variant, ...extraArgs],
        envExtra,
        timeoutMs,
      );
      const vMap = roundRuns.get(variant) as Map<string, SampleStats[]>;
      const eMap = roundExtra.get(variant) as Map<string, Record<string, unknown> | undefined>;
      for (const row of rows) {
        const list = vMap.get(row.workload) ?? [];
        list.push(row.stats);
        vMap.set(row.workload, list);
        if (row.extra) eMap.set(row.workload, row.extra);
      }
    }

    const baseMap = roundRuns.get(baselineVariant) as Map<string, SampleStats[]>;
    const baseExtra = roundExtra.get(baselineVariant) as Map<string, Record<string, unknown> | undefined>;
    for (const candidate of candidateVariants) {
      const candMap = roundRuns.get(candidate) as Map<string, SampleStats[]>;
      const candExtra = roundExtra.get(candidate) as Map<string, Record<string, unknown> | undefined>;
      const slotMap = byCandidate.get(candidate) as Map<string, VariantSlot>;
      const onlyMap = candOnly.get(candidate) as Map<string, CandOnlySlot>;

      for (const [workload, aList] of baseMap) {
        const bList = candMap.get(workload);
        if (!bList) continue;
        if (aList.length !== 2 || bList.length !== 2) {
          throw new Error(`Incomplete ABBA block in round ${r + 1} for ${candidate}/${workload}`);
        }
        const slot = slotMap.get(workload) ?? {
          aRuns: [],
          bRuns: [],
          aRoundMedians: [],
          bRoundMedians: [],
          aaRatios: [],
        };
        slot.aRuns.push(aList[0] as SampleStats, aList[1] as SampleStats);
        slot.bRuns.push(bList[0] as SampleStats, bList[1] as SampleStats);

        const a1 = (aList[0] as SampleStats).medianMs;
        const a2 = (aList[1] as SampleStats).medianMs;
        const b1 = (bList[0] as SampleStats).medianMs;
        const b2 = (bList[1] as SampleStats).medianMs;
        slot.aRoundMedians.push((a1 + a2) / 2);
        slot.bRoundMedians.push((b1 + b2) / 2);
        if (a1 > 0 && a2 > 0) slot.aaRatios.push(Math.max(a1 / a2, a2 / a1));
        const bex = baseExtra.get(workload);
        if (bex) slot.baselineExtra = bex;
        const ex = candExtra.get(workload);
        if (ex) slot.extra = ex;
        slotMap.set(workload, slot);
      }

      // Preserve candidate-only workloads (such as Path 01's 2x2 durability-vs-coalescing matrix).
      for (const [workload, bList] of candMap) {
        if (baseMap.has(workload)) continue;
        if (bList.length !== 2) {
          throw new Error(`Incomplete candidate-only block in round ${r + 1} for ${candidate}/${workload}`);
        }
        const slot = onlyMap.get(workload) ?? { runs: [], roundMedians: [] };
        const b1 = bList[0] as SampleStats;
        const b2 = bList[1] as SampleStats;
        slot.runs.push(b1, b2);
        slot.roundMedians.push((b1.medianMs + b2.medianMs) / 2);
        const ex = candExtra.get(workload);
        if (ex) slot.extra = ex;
        onlyMap.set(workload, slot);
      }
    }
  }

  const comparisons: AbbaSummary[] = [];
  const candidateObservations: CandidateObservation[] = [];
  for (const candidate of candidateVariants) {
    const slotMap = byCandidate.get(candidate) as Map<string, VariantSlot>;
    for (const [workload, slot] of slotMap) {
      const aaSorted = [...slot.aaRatios].sort((a, b) => a - b);
      const measuredNoise = aaSorted.length > 0 ? quantile(aaSorted, 0.95) : 1.05;
      const noiseFloorRatio = Math.max(1.03, measuredNoise);

      const baselineMerged = mergeProcessStats(slot.aRuns);
      const candidateMerged = mergeProcessStats(slot.bRuns);
      const cmp = compareProcessMedians(
        slot.aRoundMedians,
        slot.bRoundMedians,
        baselineMerged.p95Ms,
        candidateMerged.p95Ms,
        noiseFloorRatio,
      );

      comparisons.push({
        workload,
        baselineVariant,
        candidateVariant: candidate,
        rounds,
        processesPerVariant: slot.aRuns.length,
        noiseFloorRatio,
        baselineRoundMediansMs: slot.aRoundMedians,
        candidateRoundMediansMs: slot.bRoundMedians,
        baseline: baselineMerged,
        candidate: candidateMerged,
        speedupMedian: cmp.speedupMedian,
        speedupP95: cmp.speedupP95,
        speedupCi95Low: cmp.speedupCi95Low,
        speedupCi95High: cmp.speedupCi95High,
        exceedsNoiseFloor: cmp.exceedsNoiseFloor,
        ...(slot.baselineExtra ? { baselineExtra: slot.baselineExtra } : {}),
        extra: slot.extra,
      });
    }

    const onlyMap = candOnly.get(candidate) as Map<string, CandOnlySlot>;
    for (const [workload, slot] of onlyMap) {
      candidateObservations.push({
        variant: candidate,
        workload,
        rounds,
        processes: slot.runs.length,
        roundMediansMs: slot.roundMedians,
        stats: mergeProcessStats(slot.runs),
        ...(slot.extra ? { extra: slot.extra } : {}),
      });
    }
  }
  return { comparisons, candidateObservations };
}

export async function runMultiVariantAbba(
  bundlePath: string,
  baselineVariant: string,
  candidateVariants: readonly string[],
  options: AbbaOptions = {},
): Promise<AbbaSummary[]> {
  return (await runMultiVariantAbbaFull(bundlePath, baselineVariant, candidateVariants, options)).comparisons;
}

/** Convenience wrapper comparing a single candidate against baseline. */
export async function runAbbaComparison(
  bundlePath: string,
  baselineVariant: string,
  candidateVariant: string,
  options: AbbaOptions = {},
): Promise<AbbaSummary[]> {
  return runMultiVariantAbba(bundlePath, baselineVariant, [candidateVariant], options);
}
