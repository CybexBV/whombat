/**
 * Path 06 benchmark worker: Integrated audit canonical formatting and signing
 * (plus experimental native verification probes kept outside production).
 *
 * Variants:
 * - `baseline`: Frozen pre-optimization `canonicalJsonBaseline` + `signEnvelopeBaseline`
 *   (`scripts/perf/baselines/06-audit-crypto-baseline.ts`) and unchanged production `verifyChain`.
 * - `6a`: Actual integrated production `canonicalEnvelope`/`canonicalJson` (`@whombat/core/audit`)
 *   and `signEnvelopeNative` (`apps/server/src/audit/sign.ts`) + experimental prototype `verifyNative`.
 * - `6b`: Same integrated production canonical formatting and signing + experimental `verifyParallel`.
 */
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as tick } from 'node:timers/promises';
import { signEnvelopeNative } from '../../../apps/server/src/audit/sign.ts';
import { canonicalJson } from '../../../packages/core/src/audit/canonical.ts';
import { canonicalEnvelope, envelopeOf, verifyChain } from '../../../packages/core/src/audit/chain.ts';
import type { EventEnvelope } from '../../../packages/core/src/domain/audit.ts';
import { canonicalJsonBaseline, signEnvelopeBaseline } from '../baselines/06-audit-crypto-baseline.ts';
import { measureSyncWorkload, measureWorkload, type SampleStats } from '../lib/harness.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';
import { makeChain, VerifyPool, verifyNative, verifyParallel } from '../prototypes/06-audit-crypto.ts';

const variant = process.argv[process.argv.indexOf('--variant') + 1] ?? '';
if (!['baseline', '6a', '6b'].includes(variant)) throw Error('invalid variant');
const stock = variant === 'baseline';
const quick = process.argv.includes('--quick');
const rng = new SeededRng(6);
const seed = rng.hex(32);
const events = makeChain(2000, seed);
const first = events[0];
if (!first) throw Error();
const event = envelopeOf(first);
const largePayload = {
  rows: Array.from({ length: 400 }, (_, i) => ({
    id: i,
    title: `audit-entry-${i}`,
    active: i % 2 === 0,
    tags: ['code', null, i * 0.5],
  })),
  meta: { version: 1, total: 400 },
};
const largeEvent: EventEnvelope = { ...event, payload: largePayload };
const payloads: WorkerPayload[] = [];
const start = performance.now();
const pool = variant === '6b' ? new VerifyPool() : null;
try {
  await pool?.ready;
  const coldPoolMs = pool ? performance.now() - start : 0;
  const opts = quick ? { warmupRuns: 2, minSamples: 4, minWallMs: 10, maxSamples: 16 } : {};
  payloads.push({
    variant,
    workload: 'canonicalJson',
    stats: await measureSyncWorkload(
      () => (stock ? canonicalJsonBaseline(event) : canonicalEnvelope(event)),
      opts,
    ),
  });
  payloads.push({
    variant,
    workload: 'canonicalJson (large 40KB)',
    stats: await measureSyncWorkload(
      () => (stock ? canonicalJsonBaseline(largePayload) : canonicalJson(largePayload)),
      opts,
    ),
  });
  payloads.push({
    variant,
    workload: 'signEnvelope',
    stats: await measureSyncWorkload(
      () => (stock ? signEnvelopeBaseline(event, seed) : signEnvelopeNative(event, seed)),
      opts,
    ),
  });
  payloads.push({
    variant,
    workload: 'signEnvelope (large 40KB)',
    stats: await measureSyncWorkload(
      () => (stock ? signEnvelopeBaseline(largeEvent, seed) : signEnvelopeNative(largeEvent, seed)),
      opts,
    ),
  });
  for (const size of [1000, 2000]) {
    const rows = events.slice(0, size);
    const lag = monitorEventLoopDelay({ resolution: 1 });
    // Let the monitor tick at the boundary of each sample. Exclude fixture
    // creation, warmup and forced GC from the delay histogram.
    const settings = {
      warmupRuns: quick ? 0 : 1,
      minSamples: quick ? 1 : 4,
      maxSamples: quick ? 1 : 12,
      minWallMs: quick ? 0 : 1000,
      unitsPerCall: size,
      unitName: 'events',
      beforeSample: async (i: number) => {
        if (i === 0) lag.enable();
        if (i >= 0) await tick(2);
      },
    };
    let stats: SampleStats;
    const check = (result: ReturnType<typeof verifyChain>) => {
      if (!result.ok || result.checked !== size) throw Error('chain rejected');
      return result.checked;
    };
    try {
      stats = pool
        ? await measureWorkload(async () => check(await verifyParallel(pool, rows)), settings)
        : await measureSyncWorkload(() => check((stock ? verifyChain : verifyNative)(rows)), settings);
    } finally {
      lag.disable();
    }
    payloads.push({
      variant,
      workload: `verifyChain ${size}`,
      stats,
      extra: {
        coldPoolMs,
        eventLoopDelayP99Ms: lag.percentile(99) / 1e6,
        eventLoopDelayMaxMs: lag.max / 1e6,
        delaySamples: lag.count,
        transferBytes: pool ? 128 * size : 0,
        provider: stock ? 'Noble' : 'Node OpenSSL (cofactorless)',
      },
    });
  }
} finally {
  await pool?.close();
}
console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
