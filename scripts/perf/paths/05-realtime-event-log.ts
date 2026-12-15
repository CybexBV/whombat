/**
 * Path 05 benchmark worker: Integrated `SessionEventLog` and `ReadMemoCache`.
 *
 * Variants:
 * - `baseline`: Frozen pre-step-6 `SessionEventLogBaseline` + `ReadMemoCachePriorBaseline`
 *   (`scripts/perf/baselines/05-realtime-event-log-baseline.ts`).
 * - `5a`: Actual integrated production `SessionEventLog` + frozen `ReadMemoCachePriorBaseline`.
 * - `5b`: Actual integrated production `SessionEventLog` + actual integrated production `ReadMemoCache`.
 */
import {
  computeContentEtagWithSize,
  mayMemoizeRead,
  ReadMemoCache,
} from '../../../apps/server/src/managed/read-cache.ts';
import type { SessionPrincipal } from '../../../apps/server/src/managed/trust.ts';
import { RealtimeBus } from '../../../apps/server/src/realtime/bus.ts';
import {
  automationFrame05,
  fixturePath05,
  jsonByteLength,
  listenPath05,
  logFrame05,
  PATH05_AT,
  PATH05_BURROW,
  PATH05_NAMES,
  ReadMemoCachePriorBaseline,
  replayPath05,
} from '../baselines/05-realtime-event-log-baseline.ts';
import { measureSyncWorkload, measureWorkload } from '../lib/harness.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';

const variant = process.argv[process.argv.indexOf('--variant') + 1] ?? '';
if (variant !== 'baseline' && variant !== '5a' && variant !== '5b') throw Error('invalid variant');
const quick = process.argv.includes('--quick');
const integratedLog = variant === '5a' || variant === '5b';
const integratedCache = variant === '5b';
const payloads: WorkerPayload[] = [];
const rng = new SeededRng(5);
const fillCount = 25_000;
const evictCount = 5_000;
const total = fillCount + evictCount;
const cap = 16 * 1024 * 1024;
const sample = logFrame05(1, '');
const overhead = sample.topic.length + 64 + jsonByteLength(sample.event);
// Alternate the two integral row sizes to fill the cap exactly.
const frames = Array.from({ length: total }, (_, i) => {
  const seq = 10_000 + i;
  const bytes = Math.floor(((i + 1) * cap) / fillCount) - Math.floor((i * cap) / fillCount);
  return logFrame05(seq, 'x'.repeat(bytes - overhead - 4));
});
const multiTopicFrames = Array.from({ length: total }, (_, i) =>
  i % 2 === 0 ? logFrame05(i, `line-${i}`) : automationFrame05(`arn_${i}`),
);
const large = quick
  ? { warmupRuns: 0, minSamples: 1, maxSamples: 1, minWallMs: 0 }
  : { warmupRuns: 1, minSamples: 4, maxSamples: 10, minWallMs: 800 };
const small = quick ? { warmupRuns: 1, minSamples: 3, minWallMs: 5, maxSamples: 10 } : {};

async function burst(subscribers: number) {
  const { log, bus } = fixturePath05(integratedLog);
  await log.start();
  let delivered = 0;
  try {
    for (let i = 0; i < subscribers; i++) {
      await listenPath05(log, String(i), () => {
        delivered++;
      });
    }
    let index = 0;
    for (const f of frames) {
      bus.publish(f);
      if (subscribers && ++index % 500 === 0) await log.flushed();
    }
    await log.flushed();
    if (delivered !== total * subscribers || log.currentFloor !== evictCount) {
      throw Error(`retention or fanout mismatch: ${log.currentFloor}, ${delivered}`);
    }
    return { delivered, floor: log.currentFloor };
  } finally {
    log.close();
  }
}

for (const subscribers of [0, 1, 4, 8, 16]) {
  const stats = await measureWorkload(() => burst(subscribers), {
    ...large,
    unitsPerCall: total,
    unitName: 'frames',
  });
  payloads.push({
    variant,
    workload: `fill 25k evict 5k × ${subscribers} subscribers`,
    stats,
    extra: {
      delivered: total * subscribers,
      cap,
      evictCount,
      heapUsedBytes: stats.memoryAfter.heapUsedBytes,
      retainedHeapDeltaBytes: stats.retainedHeapDeltaBytes,
      processMaxRssBytes: stats.processMaxRssBytes,
    },
  });
}

// Single-topic full and tail replay (plus post-sweep ring capacity verification).
const { bus, log } = fixturePath05(integratedLog);
await log.start();
try {
  for (const f of frames) bus.publish(f);
  for (const since of [5000, 29900]) {
    const stats = await measureSyncWorkload(() => replayPath05(log, PATH05_NAMES, since), small);
    const replayed = replayPath05(log, PATH05_NAMES, since).length;
    payloads.push({ variant, workload: `replay since ${since}`, stats, extra: { replayed } });
  }
  const swept = await log.sweep(new Date(Date.parse(PATH05_AT) + 60_000));
  if (swept !== fillCount) throw Error(`unexpected sweep count: ${swept}`);
  const ring = (log as unknown as { ring: { capacity?: number } | unknown[] }).ring;
  const postSweepCapacity = Array.isArray(ring) ? ring.length : (ring.capacity ?? -1);
  if (integratedLog && postSweepCapacity !== 32) {
    throw Error(`expected shrunk ring capacity 32 after sweep, got ${postSweepCapacity}`);
  }
} finally {
  log.close();
}

// Multi-topic full replay (25k interleaved entries across 2 active topics after 5k evictions).
const multi = fixturePath05(integratedLog, {
  maxAgeMs: 60_000,
  maxCount: fillCount,
  maxBytes: 128 * 1024 * 1024,
});
await multi.log.start();
try {
  for (const f of multiTopicFrames) multi.bus.publish(f);
  const stats = await measureSyncWorkload(() => replayPath05(multi.log, PATH05_NAMES, evictCount), small);
  const replayed = replayPath05(multi.log, PATH05_NAMES, evictCount);
  if (replayed.length !== fillCount || replayed[0]?.id !== evictCount + 1 || replayed.at(-1)?.id !== total) {
    throw Error(`multi-topic replay mismatch: len=${replayed.length}`);
  }
  payloads.push({
    variant,
    workload: 'replay 25k across 2 topics',
    stats,
    extra: { replayed: replayed.length },
  });
} finally {
  multi.log.close();
}

const eraseStats = await measureWorkload(async () => {
  const { log: l, bus: b } = fixturePath05(integratedLog);
  await l.start();
  let delivered = 0;
  try {
    for (let i = 0; i < 8; i++) {
      await listenPath05(l, String(i), () => {
        delivered++;
      });
    }
    for (let i = 0; i < 256; i++) b.publish(automationFrame05(`arn_${i}`));
    await Promise.resolve();
    b.erase({ burrowId: PATH05_BURROW, runIds: ['arn_0', 'arn_20'] });
    await l.flushed();
    if (delivered !== 254 * 8) throw Error(`erasure mismatch: ${delivered}`);
    return delivered;
  } finally {
    l.close();
  }
}, small);
payloads.push({ variant, workload: 'async enrichment and erase', stats: eraseStats });

const ops = ['channels.list', 'audit.list', 'home.overview', 'messages.list', 'things.page'];
const viewer: SessionPrincipal = {
  peerId: 'example',
  publicKey: '0'.repeat(64),
  account: null,
  endpoint: null,
  authzGeneration: 1,
};
const trace = Array.from({ length: 1000 }, (_, i) => ({ kind: rng.int(0, 9), op: rng.pick(ops), i }));
function mixed(useIntegrated: boolean) {
  const b = new RealtimeBus();
  const cache = useIntegrated ? new ReadMemoCache(b) : new ReadMemoCachePriorBaseline(b);
  let hits = 0;
  let reads = 0;
  let globalInvalidations = 0;
  try {
    for (const { kind, op, i } of trace) {
      if (i % 250 === 249) {
        if (i === 249) b.bumpRevision();
        else if (i === 499) b.control({ type: 'authz.changed', generation: 2, accountId: 'acc_example' });
        else b.erase({ burrowId: PATH05_BURROW });
        globalInvalidations++;
      } else if (kind < 3) b.publish(logFrame05(i, 'working'));
      else if (kind === 3) {
        b.publish({
          at: PATH05_AT,
          topic: 'conv:cnv_example',
          eventId: null,
          event: { type: 'message.deleted', conversationId: 'cnv_example', messageId: `msg_${i}` },
        });
      }
      const input = { limit: 20 };
      const key = cache.key(viewer, op, input, 'en');
      const rev = b.globalRevision();
      const cached = mayMemoizeRead(op) ? cache.getEntry(key, i) : null;
      reads++;
      if (cached) {
        hits++;
        continue;
      }
      const output = { items: Array.from({ length: 20 }, (_, id) => ({ id, label: op })) };
      if (mayMemoizeRead(op)) cache.set(key, output, rev, i);
      else computeContentEtagWithSize(output);
    }
    return { hits, reads, hitRate: hits / reads, globalInvalidations };
  } finally {
    cache.close();
  }
}

function epochChecks() {
  const b = new RealtimeBus();
  const cache = new ReadMemoCache(b);
  try {
    const actions = {
      zeroFrame: () => b.bumpRevision(),
      control: () => b.control({ type: 'authz.changed', generation: 2, accountId: 'acc_example' }),
      erase: () => b.erase({ burrowId: PATH05_BURROW }),
      gapThenRunLog: () => {
        b.bumpRevision();
        b.publish(logFrame05(1, 'after-gap'));
      },
    };
    const checks: Record<string, boolean> = {};
    for (const [name, act] of Object.entries(actions)) {
      const rev = b.globalRevision();
      const affected = ops.filter(mayMemoizeRead);
      const keys = affected.map((op) => cache.key(viewer, op, {}, 'en'));
      for (const k of keys) cache.set(k, { rev }, rev);
      if (!keys.every((k) => cache.getEntry(k))) throw Error('missing seeded entry');
      act();
      checks[name] = keys.every((k) => !cache.getEntry(k));
      if (!checks[name]) throw Error(`stale memo entry after ${name}`);
    }
    return checks;
  } finally {
    cache.close();
  }
}

const stats = await measureSyncWorkload(() => mixed(integratedCache), small);
const ref = integratedCache ? await measureSyncWorkload(() => mixed(false), small) : stats;
payloads.push({
  variant,
  workload: 'mixed read trace',
  stats,
  extra: {
    ...mixed(integratedCache),
    epochChecks: integratedCache ? epochChecks() : undefined,
    baselineHitRate: mixed(false).hitRate,
    latencyDeltaMs: stats.medianMs - ref.medianMs,
  },
});
console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
