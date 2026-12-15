import {
  computeContentEtagWithSize,
  mayMemoizeRead,
  ReadMemoCache,
} from '../../../apps/server/src/managed/read-cache.ts';
import { RealtimeBus } from '../../../apps/server/src/realtime/bus.ts';
import { measureSyncWorkload, measureWorkload } from '../lib/harness.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';
import {
  at,
  automationFrame,
  burrow,
  fixture,
  jsonBytes,
  listen,
  logFrame,
  names,
  replay,
  VectorMemo,
} from '../prototypes/05-realtime-event-log.ts';

const variant = process.argv[process.argv.indexOf('--variant') + 1] ?? '';
if (!['baseline', '5a', '5b'].includes(variant)) throw Error('invalid variant');
const quick = process.argv.includes('--quick');
const optimized = variant === '5a';
const payloads: WorkerPayload[] = [];
const rng = new SeededRng(5);
const fillCount = 25000,
  evictCount = 5000,
  total = fillCount + evictCount;
const cap = 16 * 1024 * 1024;
const sample = logFrame(1, '');
const overhead = sample.topic.length + 64 + jsonBytes(sample.event);
// Alternate the two integral row sizes to fill the cap exactly.
const frames = Array.from({ length: total }, (_, i) => {
  const seq = 10000 + i;
  const bytes = Math.floor(((i + 1) * cap) / fillCount) - Math.floor((i * cap) / fillCount);
  return logFrame(seq, 'x'.repeat(bytes - overhead - 4));
});
const large = quick
  ? { warmupRuns: 0, minSamples: 1, maxSamples: 1, minWallMs: 0 }
  : { warmupRuns: 1, minSamples: 4, maxSamples: 10, minWallMs: 800 };
const small = quick ? { warmupRuns: 1, minSamples: 3, minWallMs: 5, maxSamples: 10 } : {};
async function burst(subscribers: number) {
  const { log, bus } = fixture(optimized);
  await log.start();
  let delivered = 0;
  try {
    for (let i = 0; i < subscribers; i++)
      await listen(log, String(i), () => {
        delivered++;
      });
    let index = 0;
    for (const f of frames) {
      bus.publish(f);
      if (subscribers && ++index % 500 === 0) await log.flushed();
    }
    await log.flushed();
    if (delivered !== total * subscribers || log.currentFloor !== evictCount)
      throw Error(`retention or fanout mismatch: ${log.currentFloor}, ${delivered}`);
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
    extra: { delivered: total * subscribers, cap, evictCount },
  });
}
const { bus, log } = fixture(optimized);
await log.start();
try {
  for (const f of frames) bus.publish(f);
  for (const since of [5000, 29900]) {
    const stats = await measureSyncWorkload(() => replay(log, names, since), small);
    payloads.push({ variant, workload: `replay since ${since}`, stats });
  }
} finally {
  log.close();
}
const eraseStats = await measureWorkload(async () => {
  const { log, bus } = fixture(optimized);
  await log.start();
  let delivered = 0;
  try {
    for (let i = 0; i < 8; i++)
      await listen(log, String(i), () => {
        delivered++;
      });
    for (let i = 0; i < 256; i++) bus.publish(automationFrame(`arn_${i}`));
    await Promise.resolve();
    bus.erase({ burrowId: burrow, runIds: ['arn_0', 'arn_20'] });
    await log.flushed();
    if (delivered !== 254 * 8) throw Error('erasure mismatch');
    return delivered;
  } finally {
    log.close();
  }
}, small);
payloads.push({ variant, workload: 'async enrichment and erase', stats: eraseStats });

const ops = ['channels.list', 'audit.list', 'home.overview', 'messages.list', 'things.page'];
const viewer = {
  peerId: 'example',
  publicKey: '0'.repeat(64),
  account: null,
  endpoint: null,
  authzGeneration: 1,
};
const trace = Array.from({ length: 1000 }, (_, i) => ({ kind: rng.int(0, 9), op: rng.pick(ops), i }));
function mixed(vector: boolean) {
  const b = new RealtimeBus();
  const cache = vector ? new VectorMemo(b) : new ReadMemoCache(b);
  let hits = 0,
    reads = 0,
    globalInvalidations = 0;
  try {
    for (const { kind, op, i } of trace) {
      if (i % 250 === 249) {
        if (i === 249) b.bumpRevision();
        else if (i === 499) b.control({ type: 'authz.changed', generation: 2, accountId: 'acc_example' });
        else b.erase({ burrowId: burrow });
        globalInvalidations++;
      } else if (kind < 3) b.publish(logFrame(i, 'working'));
      else if (kind === 3)
        b.publish({
          at,
          topic: 'conv:cnv_example',
          eventId: null,
          event: { type: 'message.deleted', conversationId: 'cnv_example', messageId: `msg_${i}` },
        });
      const input = { limit: 20 };
      const key =
        cache instanceof VectorMemo
          ? cache.viewerKey(viewer, op, input, 'en')
          : cache.key(viewer, op, input, 'en');
      const rev = b.globalRevision();
      const cached =
        cache instanceof VectorMemo ? cache.get(op, key, i) : mayMemoizeRead(op) ? cache.get(key, i) : null;
      reads++;
      if (cached) {
        hits++;
        continue;
      }
      const output = { items: Array.from({ length: 20 }, (_, id) => ({ id, label: op })) };
      if (cache instanceof VectorMemo) cache.set(op, key, output, rev, i);
      else if (mayMemoizeRead(op)) cache.set(key, output, rev, i);
      else computeContentEtagWithSize(output);
    }
    return { hits, reads, hitRate: hits / reads, globalInvalidations };
  } finally {
    cache.close();
  }
}
function epochChecks() {
  const bus = new RealtimeBus();
  const cache = new VectorMemo(bus);
  try {
    const actions = {
      zeroFrame: () => bus.bumpRevision(),
      control: () => bus.control({ type: 'authz.changed', generation: 2, accountId: 'acc_example' }),
      erase: () => bus.erase({ burrowId: burrow }),
    };
    const checks: Record<string, boolean> = {};
    for (const [name, act] of Object.entries(actions)) {
      const rev = bus.globalRevision();
      const affected = ops.filter(mayMemoizeRead);
      for (const op of affected) cache.set(op, op, { rev }, rev);
      if (!affected.every((op) => cache.get(op, op))) throw Error('missing seeded entry');
      act();
      checks[name] = affected.every((op) => !cache.get(op, op));
      if (!checks[name]) throw Error('stale memo entry');
    }
    return checks;
  } finally {
    cache.close();
  }
}
const vector = variant === '5b';
const stats = await measureSyncWorkload(() => mixed(vector), small);
const ref = vector ? await measureSyncWorkload(() => mixed(false), small) : stats;
payloads.push({
  variant,
  workload: 'mixed read trace',
  stats,
  extra: {
    ...mixed(vector),
    epochChecks: vector ? epochChecks() : undefined,
    baselineHitRate: mixed(false).hitRate,
    latencyDeltaMs: stats.medianMs - ref.medianMs,
  },
});
console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
