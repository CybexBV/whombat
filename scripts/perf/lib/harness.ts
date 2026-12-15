/**
 * Publication-grade statistical micro/macro-benchmark engine for Whombat perf experiments.
 *
 * Guarantees:
 * - Captures cold first-call latency separately before JIT warmup.
 * - Provides both `measureSyncWorkload` (process.hrtime.bigint + inner batching, zero await floor)
 *   and `measureWorkload` (async workloads) enforcing BOTH minimum sample count AND minimum wall time.
 * - Drains PerformanceObserver GC records cleanly and filters strictly by the timed interval.
 * - Reports actual measured throughput (completed ops / elapsed wall seconds) separately from latency.
 * - Reports high-water RSS via process.resourceUsage().maxRSS alongside retained heap & external memory.
 * - Consumes real output outside the timed region so DCE cannot eliminate work and digests never bias timings.
 */
import { PerformanceObserver, performance } from 'node:perf_hooks';
import { SeededRng } from './prng.ts';

export interface MemorySnapshot {
  rssBytes: number;
  heapUsedBytes: number;
  externalBytes: number;
  arrayBuffersBytes: number;
}

export interface GcStats {
  count: number;
  durationMs: number;
}

export interface SampleStats {
  count: number;
  /** Number of logical calls executed inside each recorded sample (>= 1 for batched sync loops). */
  batchSize: number;
  /** Total logical calls timed across all samples (count * batchSize). */
  totalOps: number;
  /** Total elapsed timed duration across all samples in milliseconds. */
  totalTimedMs: number;
  /** Cold single-call duration prior to warmup. */
  coldFirstMs: number;
  minMs: number;
  medianMs: number;
  meanMs: number;
  p95Ms: number;
  p99Ms: number;
  /** True only when sample count >= 100 so p99 is statistically supported. */
  p99Valid: boolean;
  maxMs: number;
  iqrMs: number;
  iqrRatio: number;
  /** Actual measured throughput: totalOps / (totalTimedMs / 1000). */
  opsPerSec: number;
  unitsPerSec?: number;
  unitName?: string;
  /** Per-sample latency normalized to milliseconds per logical call. */
  samplesMs: number[];
  gc: GcStats;
  retainedHeapDeltaBytes: number;
  peakRssBytes: number;
  processMaxRssBytes: number;
  memoryAfter: MemorySnapshot;
  sinkChecksum: number;
}

export interface BenchmarkOptions {
  /** Number of warmup calls after capturing coldFirstMs (default 12). */
  warmupRuns?: number;
  /** Minimum timed samples to collect (default 40). */
  minSamples?: number;
  /** Maximum timed samples to collect (default 400). */
  maxSamples?: number;
  /** Minimum total timed duration in ms (default 600). */
  minWallMs?: number;
  /** Hard ceiling on total timed duration in ms (default 8000, only after minSamples reached or 3x hard cap). */
  maxWallMs?: number;
  /** For sync workloads: target minimum duration per batched sample in ms (default 1.5). */
  targetSampleMs?: number;
  /** Logical units processed per call (for units/sec, e.g., messages, frames, MiB). */
  unitsPerCall?: number;
  unitName?: string;
  /** Optional reset hook run outside the timed window before each sample. */
  beforeSample?: (index: number) => void | Promise<void>;
  /** Optional sink function run outside the timed window to prevent DCE and hash results. */
  sink?: (result: unknown) => number;
}

export interface PairedComparison {
  baselineMedianMs: number;
  candidateMedianMs: number;
  baselineP95Ms: number;
  candidateP95Ms: number;
  speedupMedian: number;
  speedupP95: number;
  speedupCi95Low: number;
  speedupCi95High: number;
  noiseFloorRatio: number;
  exceedsNoiseFloor: boolean;
}

export function takeMemorySnapshot(): MemorySnapshot {
  const m = process.memoryUsage();
  return {
    rssBytes: m.rss,
    heapUsedBytes: m.heapUsed,
    externalBytes: m.external,
    arrayBuffersBytes: m.arrayBuffers,
  };
}

export function processMaxRssBytes(): number {
  // On Linux getrusage ru_maxrss is in KiB; convert to bytes.
  const ru = process.resourceUsage();
  return ru.maxRSS * 1024;
}

export function forceGc(): void {
  const g = (globalThis as { gc?: () => void }).gc;
  if (typeof g === 'function') {
    g();
    g();
  }
}

export function defaultSink(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return (value * 1000) | 0;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    let h = value.length | 0;
    const step = Math.max(1, (value.length / 64) | 0);
    for (let i = 0; i < value.length; i += step) {
      h = (Math.imul(h, 31) + value.charCodeAt(i)) | 0;
    }
    return h;
  }
  if (value instanceof Uint8Array) {
    let h = value.byteLength | 0;
    const step = Math.max(1, (value.byteLength / 64) | 0);
    for (let i = 0; i < value.byteLength; i += step) {
      h = (Math.imul(h, 31) + (value[i] as number)) | 0;
    }
    return h;
  }
  if (Array.isArray(value)) {
    let h = value.length | 0;
    if (value.length > 0) h = (Math.imul(h, 31) + defaultSink(value[0])) | 0;
    if (value.length > 1) h = (Math.imul(h, 31) + defaultSink(value[value.length - 1])) | 0;
    return h;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    let h = keys.length | 0;
    for (let i = 0; i < Math.min(keys.length, 8); i++) {
      const k = keys[i] as string;
      h = (Math.imul(h, 31) + k.length + defaultSink((value as Record<string, unknown>)[k])) | 0;
    }
    return h;
  }
  return 1;
}

export function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0] as number;
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return (sorted[lo] as number) * (1 - frac) + (sorted[hi] as number) * frac;
}

export function summarizeSamples(
  samplesMs: readonly number[],
  batchSize: number,
  totalTimedMs: number,
  coldFirstMs: number,
  gc: GcStats,
  retainedHeapDeltaBytes: number,
  peakRssBytes: number,
  sinkChecksum: number,
  memoryAfter: MemorySnapshot,
  unitsPerCall?: number,
  unitName?: string,
): SampleStats {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const meanMs = sorted.length > 0 ? sum / sorted.length : 0;
  const medianMs = quantile(sorted, 0.5);
  const q25 = quantile(sorted, 0.25);
  const q75 = quantile(sorted, 0.75);
  const p95Ms = quantile(sorted, 0.95);
  const p99Ms = quantile(sorted, 0.99);
  const iqrMs = q75 - q25;
  const totalOps = sorted.length * batchSize;
  const opsPerSec = totalTimedMs > 0 ? (totalOps * 1000) / totalTimedMs : Number.POSITIVE_INFINITY;
  const maxRss = Math.max(peakRssBytes, processMaxRssBytes());
  return {
    count: sorted.length,
    batchSize,
    totalOps,
    totalTimedMs,
    coldFirstMs,
    minMs: sorted[0] ?? 0,
    medianMs,
    meanMs,
    p95Ms,
    p99Ms,
    p99Valid: sorted.length >= 100,
    maxMs: sorted[sorted.length - 1] ?? 0,
    iqrMs,
    iqrRatio: medianMs > 0 ? iqrMs / medianMs : 0,
    opsPerSec,
    ...(unitsPerCall !== undefined ? { unitsPerSec: opsPerSec * unitsPerCall, unitName } : {}),
    samplesMs: [...samplesMs],
    gc,
    retainedHeapDeltaBytes,
    peakRssBytes,
    processMaxRssBytes: maxRss,
    memoryAfter,
    sinkChecksum,
  };
}

interface GcWindow {
  finish: () => Promise<GcStats>;
}

function startGcWindow(): GcWindow {
  const entries: Array<{ startTime: number; duration: number }> = [];
  const obs = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      entries.push({ startTime: entry.startTime, duration: entry.duration });
    }
  });
  obs.observe({ entryTypes: ['gc'] });
  const winStart = performance.now();

  return {
    finish: async () => {
      const winEnd = performance.now();
      // Drain queued GC observer callbacks before disconnecting so synchronous GCs are never missed.
      await new Promise<void>((r) => setImmediate(r));
      await new Promise<void>((r) => setImmediate(r));
      obs.disconnect();
      let count = 0;
      let durationMs = 0;
      for (const e of entries) {
        if (e.startTime >= winStart - 0.5 && e.startTime <= winEnd + 0.5) {
          count += 1;
          durationMs += e.duration;
        }
      }
      return { count, durationMs };
    },
  };
}

/**
 * Measures a synchronous workload with zero async/await overhead using `process.hrtime.bigint()`.
 * Automatically calibrates inner batch size so each timed sample spans >= `targetSampleMs` (default 1.5 ms),
 * preventing timer resolution jitter from flattening 10x-100x microsecond-scale speedups.
 */
export async function measureSyncWorkload<T>(
  fn: (iteration: number) => T,
  options: BenchmarkOptions = {},
): Promise<SampleStats> {
  const warmupRuns = options.warmupRuns ?? 15;
  const minSamples = options.minSamples ?? 40;
  const maxSamples = options.maxSamples ?? 300;
  const minWallMs = options.minWallMs ?? 500;
  const maxWallMs = options.maxWallMs ?? 6000;
  const targetSampleMs = options.targetSampleMs ?? 1.5;
  const sink = options.sink ?? defaultSink;
  const hasBefore = typeof options.beforeSample === 'function';

  let checksum = 0;

  // 1. Cold single call before warmup.
  if (hasBefore) await options.beforeSample?.(-1);
  const c0 = process.hrtime.bigint();
  const coldOut = fn(-1);
  const coldFirstMs = Number(process.hrtime.bigint() - c0) / 1e6;
  checksum = (checksum ^ sink(coldOut)) | 0;

  // 2. Warmup iterations for JIT tier-up and inline-cache stabilization.
  let warmupTotalMs = 0;
  for (let i = 0; i < warmupRuns; i++) {
    if (hasBefore) await options.beforeSample?.(-(i + 2));
    const w0 = process.hrtime.bigint();
    const out = fn(-(i + 2));
    warmupTotalMs += Number(process.hrtime.bigint() - w0) / 1e6;
    checksum = (checksum ^ sink(out)) | 0;
  }

  // Calibrate batchSize when beforeSample is absent so fast sync ops stay well above timer floor.
  let batchSize = 1;
  if (!hasBefore && warmupRuns > 0) {
    const avgMs = warmupTotalMs / warmupRuns;
    if (avgMs > 0 && avgMs < targetSampleMs) {
      batchSize = Math.min(4096, Math.max(1, Math.ceil(targetSampleMs / avgMs)));
    }
  }

  forceGc();
  const memBefore = takeMemorySnapshot();
  let peakRss = memBefore.rssBytes;
  const gcWin = startGcWindow();

  const samplesMs: number[] = [];
  let totalTimedMs = 0;
  let opCounter = 0;

  for (let s = 0; s < maxSamples; s++) {
    if (hasBefore) await options.beforeSample?.(s);
    const t0 = process.hrtime.bigint();
    let lastOut: T | undefined;
    for (let b = 0; b < batchSize; b++) {
      lastOut = fn(opCounter++);
    }
    const sampleMs = Number(process.hrtime.bigint() - t0) / 1e6;
    checksum = (checksum ^ sink(lastOut)) | 0;
    samplesMs.push(sampleMs / batchSize);
    totalTimedMs += sampleMs;
    const rss = process.memoryUsage.rss();
    if (rss > peakRss) peakRss = rss;
    if (samplesMs.length >= minSamples && totalTimedMs >= minWallMs) break;
    if (samplesMs.length >= minSamples && totalTimedMs >= maxWallMs) break;
    if (totalTimedMs >= maxWallMs * 3 && samplesMs.length >= 15) break;
  }

  const gc = await gcWin.finish();
  forceGc();
  const memAfter = takeMemorySnapshot();
  if (memAfter.rssBytes > peakRss) peakRss = memAfter.rssBytes;

  return summarizeSamples(
    samplesMs,
    batchSize,
    totalTimedMs,
    coldFirstMs,
    gc,
    memAfter.heapUsedBytes - memBefore.heapUsedBytes,
    peakRss,
    checksum,
    memAfter,
    options.unitsPerCall,
    options.unitName,
  );
}

/** Measures an async workload function with strict warmup, drained GC observation, and anti-DCE. */
export async function measureWorkload<T>(
  fn: (iteration: number) => T | Promise<T>,
  options: BenchmarkOptions = {},
): Promise<SampleStats> {
  const warmupRuns = options.warmupRuns ?? 12;
  const minSamples = options.minSamples ?? 35;
  const maxSamples = options.maxSamples ?? 400;
  const minWallMs = options.minWallMs ?? 600;
  const maxWallMs = options.maxWallMs ?? 8000;
  const sink = options.sink ?? defaultSink;

  let checksum = 0;

  if (options.beforeSample) await options.beforeSample(-1);
  const c0 = process.hrtime.bigint();
  const coldOut = await fn(-1);
  const coldFirstMs = Number(process.hrtime.bigint() - c0) / 1e6;
  checksum = (checksum ^ sink(coldOut)) | 0;

  for (let i = 0; i < warmupRuns; i++) {
    if (options.beforeSample) await options.beforeSample(-(i + 2));
    const out = await fn(-(i + 2));
    checksum = (checksum ^ sink(out)) | 0;
  }

  forceGc();
  const memBefore = takeMemorySnapshot();
  let peakRss = memBefore.rssBytes;
  const gcWin = startGcWindow();

  const samplesMs: number[] = [];
  let totalTimedMs = 0;

  for (let i = 0; i < maxSamples; i++) {
    if (options.beforeSample) await options.beforeSample(i);
    const t0 = process.hrtime.bigint();
    const out = await fn(i);
    const dt = Number(process.hrtime.bigint() - t0) / 1e6;
    checksum = (checksum ^ sink(out)) | 0;
    samplesMs.push(dt);
    totalTimedMs += dt;
    const rss = process.memoryUsage.rss();
    if (rss > peakRss) peakRss = rss;
    if (samplesMs.length >= minSamples && totalTimedMs >= minWallMs) break;
    if (samplesMs.length >= minSamples && totalTimedMs >= maxWallMs) break;
    if (totalTimedMs >= maxWallMs * 3 && samplesMs.length >= 15) break;
  }

  const gc = await gcWin.finish();
  forceGc();
  const memAfter = takeMemorySnapshot();
  if (memAfter.rssBytes > peakRss) peakRss = memAfter.rssBytes;

  return summarizeSamples(
    samplesMs,
    1,
    totalTimedMs,
    coldFirstMs,
    gc,
    memAfter.heapUsedBytes - memBefore.heapUsedBytes,
    peakRss,
    checksum,
    memAfter,
    options.unitsPerCall,
    options.unitName,
  );
}

/**
 * Computes paired block bootstrap statistics across independent ABBA/BAAB process-round medians,
 * avoiding artificially narrow CIs from autocorrelated within-process samples.
 */
export function compareProcessMedians(
  baselineRoundMediansMs: readonly number[],
  candidateRoundMediansMs: readonly number[],
  baselineP95Ms: number,
  candidateP95Ms: number,
  noiseFloorRatio = 1.05,
  bootstrapIterations = 2000,
): PairedComparison {
  if (
    baselineRoundMediansMs.length === 0 ||
    baselineRoundMediansMs.length !== candidateRoundMediansMs.length
  ) {
    throw new Error('Paired round medians must be non-empty and equal length');
  }
  const n = baselineRoundMediansMs.length;
  const pairRatios = baselineRoundMediansMs.map((b, i) => {
    const c = candidateRoundMediansMs[i] as number;
    return c > 0 ? b / c : Number.POSITIVE_INFINITY;
  });
  const bSorted = [...baselineRoundMediansMs].sort((a, b) => a - b);
  const cSorted = [...candidateRoundMediansMs].sort((a, b) => a - b);
  const rSorted = [...pairRatios].sort((a, b) => a - b);

  const baselineMedianMs = quantile(bSorted, 0.5);
  const candidateMedianMs = quantile(cSorted, 0.5);
  const speedupMedian = quantile(rSorted, 0.5);
  const speedupP95 = candidateP95Ms > 0 ? baselineP95Ms / candidateP95Ms : Number.POSITIVE_INFINITY;

  const rng = new SeededRng(0x5eed1234);
  const boot: number[] = [];
  const draw = new Array<number>(n);
  for (let r = 0; r < bootstrapIterations; r++) {
    for (let i = 0; i < n; i++) draw[i] = pairRatios[rng.u32() % n] as number;
    draw.sort((a, b) => a - b);
    boot.push(quantile(draw, 0.5));
  }
  boot.sort((a, b) => a - b);
  const speedupCi95Low = quantile(boot, 0.025);
  const speedupCi95High = quantile(boot, 0.975);

  return {
    baselineMedianMs,
    candidateMedianMs,
    baselineP95Ms,
    candidateP95Ms,
    speedupMedian,
    speedupP95,
    speedupCi95Low,
    speedupCi95High,
    noiseFloorRatio,
    exceedsNoiseFloor: speedupCi95Low > noiseFloorRatio,
  };
}

/**
 * Sample-level bootstrap comparison (used when summarizing single-process or pooled data).
 */
export function compareSamples(
  baselineSamplesMs: readonly number[],
  candidateSamplesMs: readonly number[],
  noiseFloorRatio = 1.05,
  bootstrapIterations = 1000,
): PairedComparison {
  const bSorted = [...baselineSamplesMs].sort((a, b) => a - b);
  const cSorted = [...candidateSamplesMs].sort((a, b) => a - b);
  const baselineMedianMs = quantile(bSorted, 0.5);
  const candidateMedianMs = quantile(cSorted, 0.5);
  const baselineP95Ms = quantile(bSorted, 0.95);
  const candidateP95Ms = quantile(cSorted, 0.95);
  const speedupMedian =
    candidateMedianMs > 0 ? baselineMedianMs / candidateMedianMs : Number.POSITIVE_INFINITY;
  const speedupP95 = candidateP95Ms > 0 ? baselineP95Ms / candidateP95Ms : Number.POSITIVE_INFINITY;

  const rng = new SeededRng(0x5eed1234);
  const ratios: number[] = [];
  const bn = baselineSamplesMs.length;
  const cn = candidateSamplesMs.length;
  const bDraw = new Array<number>(bn);
  const cDraw = new Array<number>(cn);

  for (let r = 0; r < bootstrapIterations; r++) {
    for (let i = 0; i < bn; i++) bDraw[i] = baselineSamplesMs[rng.u32() % bn] as number;
    for (let i = 0; i < cn; i++) cDraw[i] = candidateSamplesMs[rng.u32() % cn] as number;
    bDraw.sort((a, b) => a - b);
    cDraw.sort((a, b) => a - b);
    const bm = quantile(bDraw, 0.5);
    const cm = quantile(cDraw, 0.5);
    ratios.push(cm > 0 ? bm / cm : Number.POSITIVE_INFINITY);
  }
  ratios.sort((a, b) => a - b);

  return {
    baselineMedianMs,
    candidateMedianMs,
    baselineP95Ms,
    candidateP95Ms,
    speedupMedian,
    speedupP95,
    speedupCi95Low: quantile(ratios, 0.025),
    speedupCi95High: quantile(ratios, 0.975),
    noiseFloorRatio,
    exceedsNoiseFloor: quantile(ratios, 0.025) > noiseFloorRatio,
  };
}
