/**
 * Path 09 benchmark worker: Integrated `agent-net` IPv4 Firewall Policy Engine.
 *
 * Variants:
 * - `baseline`: Frozen pre-optimization `HeldPolicyBaseline` + `decideBaseline`
 *   (`scripts/perf/baselines/09-agent-net-baseline.ts`).
 * - `9a`: Prototype policy-owned parsed ranges + `/32` Set (`scripts/perf/prototypes/09-agent-net.ts`).
 * - `9b`: Actual integrated production `@whombat/agent-net` `HeldPolicy` + `decide`
 *   (strict IPv4 parser, compiled `/32` Set + merged sorted `Uint32Array` intervals,
 *   and frozen snapshot reuse across unchanged renewals).
 */
import { HeldPolicy } from '../../../apps/agent-net/src/held.ts';
import { decide, type NetPolicy } from '../../../apps/agent-net/src/rules.ts';
import { decideBaseline, HeldPolicyBaseline } from '../baselines/09-agent-net-baseline.ts';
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
  const wall9a = variant === '9a' ? makeWall('9a') : null;
  const prodHeld = variant === '9b' ? new HeldPolicy(() => 0) : null;
  const baseHeld = new HeldPolicyBaseline(() => 0);

  const t = process.hrtime.bigint();
  if (wall9a) wall9a.prepare(policy, host);
  else if (prodHeld) prodHeld.set(policy);
  const coldCompileMs = variant === 'baseline' ? 0 : Number(process.hrtime.bigint() - t) / 1e6;
  baseHeld.set(policy);

  const staticPolicy = variant === '9b' ? (prodHeld?.get() as NetPolicy) : (baseHeld.get() as NetPolicy);
  const check =
    variant === 'baseline' ? decideBaseline : variant === '9a' ? (wall9a?.decide ?? decide) : decide;
  const miss = '10.100.200.1';
  const cases: [string, string][] = [['miss', miss]];
  if (size)
    cases.push(['early', addressAt(0)], ['middle', addressAt(size >>> 1)], ['late', addressAt(size - 1)]);
  cases.push(['refresh', size ? addressAt(size - 1) : miss]);

  for (const [kind, address] of cases) {
    const held = variant === '9b' ? new HeldPolicy(() => 0) : new HeldPolicyBaseline(() => 0);
    held.set(policy);
    const refHeld = new HeldPolicyBaseline(() => 0);
    refHeld.set(policy);
    const ports = Array.from({ length: 64 }, () => rng.pick([443, 80, 25]));
    function call(
      fn: typeof decide,
      holder: { set(p: NetPolicy): void; get(): NetPolicy | null },
      fixedPolicy: NetPolicy,
      i: number,
    ) {
      const port = ports[i & 63] as number;
      if (kind !== 'refresh') return fn(address, port, fixedPolicy, host);
      if ((i & 3) === 0)
        holder.set({
          ...policy,
          production: policy.production.slice(),
          open: i & 4 ? [{ address, port, ttlMs: 100 }] : [],
        });
      if ((i & 7) === 0) host.hostAddresses = [i & 8 ? address : '10.100.255.1'];
      const current = holder.get();
      if (!current) throw Error('policy missing');
      return fn(address, port, current, host);
    }
    const units = kind === 'refresh' ? 16 : 1;
    const measure = (
      fn: typeof decide,
      holder: { set(p: NetPolicy): void; get(): NetPolicy | null },
      fixedPolicy: NetPolicy,
      i: number,
    ) => {
      if (units === 1) return call(fn, holder, fixedPolicy, i);
      let allowed = 0;
      for (let j = 0; j < units; j++) if (call(fn, holder, fixedPolicy, j).ok) allowed++;
      return allowed;
    };
    const opts = quick
      ? { warmupRuns: 3, minSamples: 4, maxSamples: 12, minWallMs: 5 }
      : { minSamples: 40, minWallMs: 150 };
    const stats = await measureSyncWorkload((i) => measure(check, held, staticPolicy, i), {
      ...opts,
      unitsPerCall: units,
      unitName: 'decisions',
    });
    const ref =
      variant !== 'baseline'
        ? await measureSyncWorkload((i) => measure(decideBaseline, refHeld, baseHeld.get() as NetPolicy, i), {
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
        productionCompilations: wall9a?.productionCompilations ?? (variant === '9b' ? 1 : 0),
        coldCompileMs,
        referenceMedianMs: ref.medianMs,
        breakEvenCalls: saved > 0 ? Math.ceil(coldCompileMs / saved) : null,
      },
    });
  }
}
console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
