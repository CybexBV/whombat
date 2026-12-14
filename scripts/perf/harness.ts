/**
 * Publication-grade benchmark harness for Whombat critical-path experiments (v2.1).
 *
 * Guarantees enforced after Council Methodology Reviews 1 & 2:
 * - Time-based warmup (>= 300ms) for stateless paths, and deterministic `fixedWarmupIters` for stateful paths
 *   so faster candidates never mutate/bloat DB or JSONL state more than baseline during warmup.
 * - Optional `beforeSample` / `afterSample` hooks so fixture mutation (`appendFileSync`, cloning) and deep
 *   parse verification stay strictly outside the timed window.
 * - Fixed `opsPerSample` shared identically between baseline and candidate.
 * - Async `setImmediate` flush before disconnecting Node 24's GC `PerformanceObserver`, so synchronous
 *   benchmarks capture true V8 GC pause time instead of silently reporting 0.0 ms.
 * - Reports `gcMsPerOp` and `gcPct` beside median/p95 latencies, plus heap allocation deltas per op.
 * - Content-sensitive FNV-1a sink hashing (`hashSink`) prevents DCE and catches lazy proxies.
 * - Paired-block hierarchical bootstrap 95% CI across ABBA process runs (no pseudo-replication).
 */
import { execFileSync } from 'node:child_process';
import { cpus, loadavg } from 'node:os';
import { PerformanceObserver, performance } from 'node:perf_hooks';

export interface BenchOptions {
  /** Minimum warmup duration in ms before timing (default 300). Ignored when `fixedWarmupIters` is set. */
  warmupMs?: number;
  /** Minimum warmup iterations (default 3). */
  minWarmupIters?: number;
  /** Exact warmup iteration count for stateful benchmarks (DB/filesystem), ensuring identical pre-timing state. */
  fixedWarmupIters?: number;
  /** Number of timed samples collected (default 25 for sync, 15 for async). */
  samples?: number;
  /** Fixed operations per sample shared identically by baseline and candidate (default 1). */
  opsPerSample?: number;
  /** Untimed setup hook called before each warmup/timed sample. */
  beforeSample?: (sampleIdx: number) => void | Promise<void>;
  /** Untimed verification hook called after each timed sample with the last return value. */
  afterSample?: (sampleIdx: number, lastResult: unknown) => void | Promise<void>;
}

export interface BenchStats {
  name: string;
  samples: number;
  opsPerSample: number;
  perOpMs: number[];
  medianMs: number;
  p95Ms: number;
  meanMs: number;
  minMs: number;
  maxMs: number;
  rsdPct: number;
  opsPerSec: number;
  gcMsTotal: number;
  gcMsPerOp: number;
  gcPct: number;
  heapDeltaBytesMedian: number;
  checksum: number;
}

export interface SpeedupCI {
  ratio: number;
  ciLow: number;
  ciHigh: number;
  ciWidthPct: number;
  significant: boolean;
  regression: boolean;
  noisy: boolean;
  baselineProcessMedians: number[];
  candidateProcessMedians: number[];
}

export interface EnvMetadata {
  recordedAt: string;
  gitSha: string;
  nodeVersion: string;
  cpuModel: string;
  pinnedCpus: string | null;
  loadAvg: number[];
  bundleSha: string | null;
  pgFsType: string | null;
}

/** Indexed lookup that throws on out-of-range access instead of using non-null assertions. */
export function at<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) throw new RangeError(`index ${index} out of bounds for length ${list.length}`);
  return value;
}

/** Deterministic Mulberry32 PRNG for reproducible workloads and bootstrap CIs. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Content-sensitive FNV-1a 32-bit sink fold to prevent DCE and catch lazy proxies. */
export function hashSink(acc: number, value: unknown): number {
  let h = (acc ^ 0x811c9dc5) >>> 0;
  const mix = (n: number) => {
    h = Math.imul(h ^ (n & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((n >>> 8) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((n >>> 16) & 0xff), 0x01000193) >>> 0;
    h = Math.imul(h ^ ((n >>> 24) & 0xff), 0x01000193) >>> 0;
  };

  if (typeof value === 'number') {
    mix(Number.isFinite(value) ? Math.trunc(value * 1000) : 0x7fffffff);
  } else if (typeof value === 'boolean') {
    mix(value ? 1 : 0);
  } else if (typeof value === 'string') {
    const len = value.length;
    mix(len);
    const step = Math.max(1, Math.floor(len / 16));
    for (let i = 0; i < len; i += step) mix(value.charCodeAt(i));
    if (len > 0) mix(value.charCodeAt(len - 1));
  } else if (value instanceof Uint8Array) {
    const len = value.byteLength;
    mix(len);
    const step = Math.max(1, Math.floor(len / 16));
    for (let i = 0; i < len; i += step) mix(value[i] ?? 0);
    if (len > 0) mix(value[len - 1] ?? 0);
  } else if (Array.isArray(value)) {
    mix(value.length);
    if (value.length > 0) h = hashSink(h, value[0]);
    if (value.length > 1) h = hashSink(h, value[value.length - 1]);
  } else if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    mix(keys.length);
    if (keys.length > 0) {
      const k0 = keys[0] as string;
      h = hashSink(h, k0);
      h = hashSink(h, (value as Record<string, unknown>)[k0]);
    }
  }
  return h >>> 0;
}

export function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

export function summarizeSamples(
  name: string,
  perOpMs: number[],
  opsPerSample: number,
  gcMsTotal: number,
  heapDeltas: number[],
  checksum: number,
): BenchStats {
  const sorted = [...perOpMs].sort((a, b) => a - b);
  const n = sorted.length;
  const medianMs = medianOf(sorted);
  const p95Idx = Math.min(n - 1, Math.ceil(n * 0.95) - 1);
  const p95Ms = sorted[p95Idx] ?? 0;
  const totalPerOpMs = perOpMs.reduce((s, v) => s + v, 0);
  const meanMs = totalPerOpMs / Math.max(1, n);
  const variance = perOpMs.reduce((s, v) => s + (v - meanMs) ** 2, 0) / Math.max(1, n - 1);
  const rsdPct = meanMs > 0 ? (Math.sqrt(variance) / meanMs) * 100 : 0;
  const minMs = sorted[0] ?? 0;
  const maxMs = sorted[n - 1] ?? 0;
  const opsPerSec = medianMs > 0 ? 1000 / medianMs : 0;
  const totalOps = Math.max(1, n * opsPerSample);
  const totalMeasuredMs = totalPerOpMs * opsPerSample;
  const gcMsPerOp = gcMsTotal / totalOps;
  const gcPct = totalMeasuredMs > 0 ? (gcMsTotal / totalMeasuredMs) * 100 : 0;
  return {
    name,
    samples: n,
    opsPerSample,
    perOpMs,
    medianMs,
    p95Ms,
    meanMs,
    minMs,
    maxMs,
    rsdPct,
    opsPerSec,
    gcMsTotal,
    gcMsPerOp,
    gcPct,
    heapDeltaBytesMedian: medianOf(heapDeltas),
    checksum,
  };
}

function maybeGc(): void {
  const g = globalThis as { gc?: () => void };
  g.gc?.();
}

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function startGcObserver(): { stop(): Promise<number> } {
  let totalMs = 0;
  let obs: PerformanceObserver | null = null;
  try {
    obs = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) totalMs += entry.duration;
    });
    obs.observe({ entryTypes: ['gc'] });
  } catch {
    obs = null;
  }
  return {
    async stop() {
      // Yield one event-loop turn so Node 24 delivers queued synchronous GC entries before disconnect.
      await nextTurn();
      obs?.disconnect();
      return totalMs;
    },
  };
}

/** Benchmark a synchronous workload with fixed opsPerSample and true Node 24 async GC capture. */
export async function measureSync(
  name: string,
  fn: (iter: number) => unknown,
  options: BenchOptions = {},
): Promise<BenchStats> {
  const warmupMs = options.warmupMs ?? 300;
  const minWarmupIters = options.minWarmupIters ?? 3;
  const fixedWarmup = options.fixedWarmupIters;
  const samples = options.samples ?? 25;
  const opsPerSample = Math.max(1, options.opsPerSample ?? 1);

  let iter = 0;
  let checksum = 0;
  if (fixedWarmup !== undefined) {
    for (let w = 0; w < fixedWarmup; w++) {
      await options.beforeSample?.(-(w + 1));
      const res = fn(iter++);
      checksum = hashSink(checksum, res);
    }
  } else {
    const warmStart = performance.now();
    while (iter < minWarmupIters || performance.now() - warmStart < warmupMs) {
      await options.beforeSample?.(-(iter + 1));
      checksum = hashSink(checksum, fn(iter++));
    }
  }

  maybeGc();
  await nextTurn();
  const gc = startGcObserver();
  const perOpMs: number[] = [];
  const heapDeltas: number[] = [];

  for (let s = 0; s < samples; s++) {
    await options.beforeSample?.(s);
    const h0 = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    let lastRes: unknown;
    for (let i = 0; i < opsPerSample; i++) {
      lastRes = fn(iter++);
      checksum = hashSink(checksum, lastRes);
    }
    const elapsed = performance.now() - t0;
    const h1 = process.memoryUsage().heapUsed;
    perOpMs.push(elapsed / opsPerSample);
    heapDeltas.push((h1 - h0) / opsPerSample);
    await options.afterSample?.(s, lastRes);
  }
  const gcMsTotal = await gc.stop();
  return summarizeSamples(name, perOpMs, opsPerSample, gcMsTotal, heapDeltas, checksum);
}

/** Benchmark an async workload with fixed opsPerSample, untimed hooks, and true Node 24 GC capture. */
export async function measureAsync(
  name: string,
  fn: (iter: number) => Promise<unknown>,
  options: BenchOptions = {},
): Promise<BenchStats> {
  const warmupMs = options.warmupMs ?? 300;
  const minWarmupIters = options.minWarmupIters ?? 3;
  const fixedWarmup = options.fixedWarmupIters;
  const samples = options.samples ?? 15;
  const opsPerSample = Math.max(1, options.opsPerSample ?? 1);

  let iter = 0;
  let checksum = 0;
  if (fixedWarmup !== undefined) {
    for (let w = 0; w < fixedWarmup; w++) {
      await options.beforeSample?.(-(w + 1));
      checksum = hashSink(checksum, await fn(iter++));
    }
  } else {
    const warmStart = performance.now();
    while (iter < minWarmupIters || performance.now() - warmStart < warmupMs) {
      await options.beforeSample?.(-(iter + 1));
      checksum = hashSink(checksum, await fn(iter++));
    }
  }

  maybeGc();
  await nextTurn();
  const gc = startGcObserver();
  const perOpMs: number[] = [];
  const heapDeltas: number[] = [];

  for (let s = 0; s < samples; s++) {
    await options.beforeSample?.(s);
    const h0 = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    let lastRes: unknown;
    for (let i = 0; i < opsPerSample; i++) {
      lastRes = await fn(iter++);
      checksum = hashSink(checksum, lastRes);
    }
    const elapsed = performance.now() - t0;
    const h1 = process.memoryUsage().heapUsed;
    perOpMs.push(elapsed / opsPerSample);
    heapDeltas.push((h1 - h0) / opsPerSample);
    await options.afterSample?.(s, lastRes);
  }
  const gcMsTotal = await gc.stop();
  return summarizeSamples(name, perOpMs, opsPerSample, gcMsTotal, heapDeltas, checksum);
}

/**
 * Deterministic hierarchical paired-block bootstrap 95% CI on median ratio (`baseline / candidate`).
 * Resamples paired ABBA process runs first (capturing between-process V8/ASLR variance), then resamples
 * samples within each selected run so correlated within-process samples never understate uncertainty.
 */
export function bootstrapPairedProcessCI(
  baseRuns: readonly BenchStats[],
  candRuns: readonly BenchStats[],
  resamples = 1000,
): SpeedupCI {
  const baselineProcessMedians = baseRuns.map((r) => r.medianMs);
  const candidateProcessMedians = candRuns.map((r) => r.medianMs);
  const allBase = baseRuns.flatMap((r) => r.perOpMs);
  const allCand = candRuns.flatMap((r) => r.perOpMs);
  const bMed = medianOf(allBase);
  const cMed = medianOf(allCand);
  const ratio = cMed > 0 ? bMed / cMed : 0;
  const pairCount = Math.min(baseRuns.length, candRuns.length);
  if (pairCount === 0 || allBase.length === 0 || allCand.length === 0 || cMed <= 0) {
    return {
      ratio,
      ciLow: ratio,
      ciHigh: ratio,
      ciWidthPct: 0,
      significant: false,
      regression: false,
      noisy: true,
      baselineProcessMedians,
      candidateProcessMedians,
    };
  }

  const rng = mulberry32(20261214);
  const ratios: number[] = [];
  for (let r = 0; r < resamples; r++) {
    const bDraw: number[] = [];
    const cDraw: number[] = [];
    for (let p = 0; p < pairCount; p++) {
      const idx = Math.floor(rng() * pairCount);
      const br = at(baseRuns, idx).perOpMs;
      const cr = at(candRuns, idx).perOpMs;
      for (let i = 0; i < br.length; i++) bDraw.push(br[Math.floor(rng() * br.length)] ?? 0);
      for (let i = 0; i < cr.length; i++) cDraw.push(cr[Math.floor(rng() * cr.length)] ?? 0);
    }
    const cm = medianOf(cDraw);
    if (cm > 0) ratios.push(medianOf(bDraw) / cm);
  }
  ratios.sort((a, b) => a - b);
  const ciLow = ratios[Math.floor(ratios.length * 0.025)] ?? ratio;
  const ciHigh = ratios[Math.min(ratios.length - 1, Math.floor(ratios.length * 0.975))] ?? ratio;
  const ciWidthPct = ratio > 0 ? ((ciHigh - ciLow) / ratio) * 100 : 100;
  return {
    ratio,
    ciLow,
    ciHigh,
    ciWidthPct,
    significant: ciLow > 1.0,
    regression: ciHigh < 1.0,
    noisy: ciWidthPct > 25,
    baselineProcessMedians,
    candidateProcessMedians,
  };
}

/** Combine multiple interleaved process runs into one aggregate sample distribution. */
export function mergeBenchRuns(name: string, runs: readonly BenchStats[]): BenchStats {
  const allPerOp = runs.flatMap((r) => r.perOpMs);
  const allHeap = runs.map((r) => r.heapDeltaBytesMedian);
  const gcMsTotal = runs.reduce((s, r) => s + r.gcMsTotal, 0);
  const opsPerSample = runs[0]?.opsPerSample ?? 1;
  let checksum = 0;
  for (const r of runs) checksum = hashSink(checksum, r.checksum);
  return summarizeSamples(name, allPerOp, opsPerSample, gcMsTotal, allHeap, checksum);
}

export function collectEnvMetadata(pinnedCpus: string | null, bundleSha: string | null): EnvMetadata {
  let gitSha = 'unknown';
  try {
    gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    // ignore outside git
  }
  return {
    recordedAt: new Date().toISOString(),
    gitSha,
    nodeVersion: process.version,
    cpuModel: cpus()[0]?.model ?? 'unknown',
    pinnedCpus,
    loadAvg: loadavg().map((n) => Number(n.toFixed(2))),
    bundleSha,
    pgFsType: process.env.PERF_PG_FSTYPE ?? null,
  };
}

/** Format milliseconds cleanly across ns/us/ms/s magnitudes. */
export function formatDuration(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  if (ms >= 1) return `${ms.toFixed(2)} ms`;
  if (ms >= 0.001) return `${(ms * 1000).toFixed(2)} us`;
  return `${(ms * 1_000_000).toFixed(1)} ns`;
}
