import { HeldPolicy } from '../../../apps/agent-net/src/held.ts';
import { decide, type NetPolicy } from '../../../apps/agent-net/src/rules.ts';
import { measureSyncWorkload } from '../lib/harness.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';
import { addressAt, makeWall, productionList } from '../prototypes/09-agent-net.ts';

const variant = process.argv[process.argv.indexOf('--variant') + 1];
if (variant !== 'baseline' && variant !== '9a' && variant !== '9b') throw Error('invalid variant');
const quick = process.argv.includes('--quick');
const rng = new SeededRng(9);
const payloads: WorkerPayload[] = [];
for (const size of [0, 32, 200, 1024, 1025, 3200, 4096]) {
  const policy: NetPolicy = {
    production: productionList(size),
    lan: true,
    homeNetworks: ['10.100.0.0/16'],
    open: [],
  };
  const host = { hostAddresses: ['10.100.255.1'], deny: ['10.100.254.0/24'] };
  const t = process.hrtime.bigint();
  const wall = variant === 'baseline' ? null : makeWall(variant);
  wall?.prepare(policy, host);
  const coldCompileMs = wall ? Number(process.hrtime.bigint() - t) / 1e6 : 0;
  const check = wall?.decide ?? decide;
  const miss = '10.100.200.1';
  const cases: [string, string][] = [['miss', miss]];
  if (size)
    cases.push(['early', addressAt(0)], ['middle', addressAt(size >>> 1)], ['late', addressAt(size - 1)]);
  cases.push(['refresh', size ? addressAt(size - 1) : miss]);
  for (const [kind, address] of cases) {
    const held = new HeldPolicy(() => 0);
    held.set(policy);
    const ports = Array.from({ length: 64 }, () => rng.pick([443, 80, 25]));
    function call(fn: typeof decide, i: number) {
      const port = ports[i & 63] as number;
      if (kind !== 'refresh') return fn(address, port, policy, host);
      if ((i & 3) === 0)
        held.set({
          ...policy,
          production: policy.production.slice(),
          open: i & 4 ? [{ address, port, ttlMs: 100 }] : [],
        });
      if ((i & 7) === 0) host.hostAddresses = [i & 8 ? address : '10.100.255.1'];
      const current = held.get();
      if (!current) throw Error('policy missing');
      return fn(address, port, current, host);
    }
    const units = kind === 'refresh' ? 16 : 1;
    const measure = (fn: typeof decide, i: number) => {
      if (units === 1) return call(fn, i);
      // A complete refresh cycle on every call, including calibration.
      // Otherwise a cheap host hit could calibrate a huge batch of misses.
      let allowed = 0;
      for (let j = 0; j < units; j++) if (call(fn, j).ok) allowed++;
      return allowed;
    };
    const opts = quick
      ? { warmupRuns: 3, minSamples: 4, maxSamples: 12, minWallMs: 5 }
      : { minSamples: 40, minWallMs: 150 };
    const stats = await measureSyncWorkload((i) => measure(check, i), {
      ...opts,
      unitsPerCall: units,
      unitName: 'decisions',
    });
    // Estimate amortization against the same mix on this machine, independently
    // of the paired comparison the outer runner makes across fresh processes.
    const ref = wall
      ? await measureSyncWorkload((i) => measure(decide, i), {
          ...opts,
          minSamples: quick ? 4 : 12,
          minWallMs: quick ? 5 : 50,
        })
      : stats;
    const saved = (ref.medianMs - stats.medianMs) / units;
    payloads.push({
      variant,
      workload: `P=${size} ${kind}`,
      stats,
      extra: {
        size,
        decisionsPerCall: units,
        productionCompilations: wall?.productionCompilations ?? 0,
        coldCompileMs,
        referenceMedianMs: ref.medianMs,
        breakEvenCalls: saved > 0 ? Math.ceil(coldCompileMs / saved) : null,
      },
    });
  }
}
console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
