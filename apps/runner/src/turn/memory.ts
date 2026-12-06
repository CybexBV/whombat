/**
 * Samples a pod (or task sandbox) cgroup v2 directory's total memory (`memory.current` and `memory.peak`)
 * while a turn runs so each turn's timing log reports its peak pod memory.
 *
 * A warm pod outlives individual turns, so `memory.peak` alone reflects the pod's lifetime peak across
 * earlier turns. Sampling `memory.current` during the turn gives this turn's peak directly, and folding in
 * `memory.peak` whenever the pod was opened for this turn or `memory.peak` strictly increased during the
 * turn also captures brief spikes between samples.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface CgroupMemoryReading {
  currentBytes: number | null;
  peakBytes: number | null;
}

export interface MemorySummary {
  /** Peak memory observed during this turn (bytes), or null when unreadable. */
  peakBytes: number | null;
  /** `memory.current` at the first readable sample (bytes), or null. */
  startBytes: number | null;
  /** `memory.current` at the last readable sample (bytes), or null. */
  endBytes: number | null;
  /** Kernel lifetime `memory.peak` of the cgroup at turn end (bytes), or null. */
  cgroupPeakBytes: number | null;
  /** Number of readable samples taken during the turn. */
  samples: number;
}

const DEFAULT_SAMPLE_INTERVAL_MS = 2_000;

async function readBytesFile(filePath: string): Promise<number | null> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Reads `memory.current` and `memory.peak` from a cgroup v2 directory. Missing files yield null. */
export async function readCgroupMemory(dir: string): Promise<CgroupMemoryReading> {
  const [currentBytes, peakBytes] = await Promise.all([
    readBytesFile(join(dir, 'memory.current')),
    readBytesFile(join(dir, 'memory.peak')),
  ]);
  return { currentBytes, peakBytes };
}

export interface PodMemorySamplerOptions {
  /** Sampling interval in ms (default 2,000). Zero or negative disables periodic sampling (start/end only). */
  intervalMs?: number;
  /** True when this turn opened the pod, so `memory.peak` reflects only this turn's life. */
  opened?: boolean;
  /** Custom reader for tests (default `readCgroupMemory`). */
  read?: (dir: string) => Promise<CgroupMemoryReading>;
}

export class PodMemorySampler {
  readonly #dir: string;
  readonly #intervalMs: number;
  readonly #opened: boolean;
  readonly #read: (dir: string) => Promise<CgroupMemoryReading>;
  #timer: NodeJS.Timeout | null = null;
  #inflight: Promise<void> | null = null;
  #stopped = false;
  #result: MemorySummary | null = null;
  #startBytes: number | null = null;
  #endBytes: number | null = null;
  #sampledPeak: number | null = null;
  #startCgroupPeak: number | null = null;
  #endCgroupPeak: number | null = null;
  #samples = 0;

  constructor(dir: string, options: PodMemorySamplerOptions = {}) {
    this.#dir = dir;
    this.#intervalMs = options.intervalMs ?? DEFAULT_SAMPLE_INTERVAL_MS;
    this.#opened = options.opened ?? false;
    this.#read = options.read ?? readCgroupMemory;
  }

  /** Starts sampling immediately and repeats on the configured interval until `stop()`. */
  start(): void {
    if (this.#stopped || this.#timer !== null) return;
    void this.sample();
    if (this.#intervalMs > 0) {
      this.#timer = setInterval(() => void this.sample(), this.#intervalMs);
      this.#timer.unref?.();
    }
  }

  /** Takes one non-overlapping reading from the cgroup directory. */
  sample(): Promise<void> {
    if (this.#inflight) return this.#inflight;
    const run = (async () => {
      const reading = await this.#read(this.#dir).catch(() => ({ currentBytes: null, peakBytes: null }));
      if (reading.currentBytes === null && reading.peakBytes === null) return;
      this.#samples += 1;
      if (reading.currentBytes !== null) {
        if (this.#startBytes === null) this.#startBytes = reading.currentBytes;
        this.#endBytes = reading.currentBytes;
        this.#sampledPeak =
          this.#sampledPeak === null
            ? reading.currentBytes
            : Math.max(this.#sampledPeak, reading.currentBytes);
      }
      if (reading.peakBytes !== null) {
        if (this.#startCgroupPeak === null) this.#startCgroupPeak = reading.peakBytes;
        this.#endCgroupPeak = reading.peakBytes;
      }
    })().finally(() => {
      if (this.#inflight === run) this.#inflight = null;
    });
    this.#inflight = run;
    return run;
  }

  /** Stops periodic sampling, takes a final reading, and returns the turn's memory summary (idempotent). */
  async stop(): Promise<MemorySummary | null> {
    if (this.#stopped) return this.#result;
    this.#stopped = true;
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    if (this.#inflight) await this.#inflight;
    await this.sample();
    this.#result = this.#summarize();
    return this.#result;
  }

  #summarize(): MemorySummary | null {
    if (this.#samples === 0) return null;
    let peakBytes = this.#sampledPeak;
    const cgroupPeakRose =
      this.#endCgroupPeak !== null &&
      this.#startCgroupPeak !== null &&
      this.#endCgroupPeak > this.#startCgroupPeak;
    if (this.#endCgroupPeak !== null && (this.#opened || cgroupPeakRose)) {
      peakBytes = peakBytes === null ? this.#endCgroupPeak : Math.max(peakBytes, this.#endCgroupPeak);
    }
    return {
      peakBytes,
      startBytes: this.#startBytes,
      endBytes: this.#endBytes,
      cgroupPeakBytes: this.#endCgroupPeak,
      samples: this.#samples,
    };
  }
}
