/**
 * Path 1 worker: the commit pipeline end to end on a disposable, durable Postgres 17 (`PERF_DATABASE_URL`).
 *
 *   --variant baseline  production `services.pipeline.commit` (direct pipeline, without the managed-command receipt)
 *   --variant 1a        `LeanPipeline` (durable)
 *   --variant 1b        `GroupCommitter` over `LeanPipeline` for run_log (durable)
 *   --variant 1c        ceiling probe, NOT durable: the four cells of synchronous_commit on/off x one event per call
 *                       or one event per coalesced range; the shared workloads report the off + coalesced cell
 *   --quick             a smoke run: few samples
 *
 * Every variant reports the same shared workloads (sendMessage, runLogLines, concurrent8RunLog,
 * mixed8WritersAndReaders, mixed8Readers) with WAL per commit in `extra`; baseline adds a stage probe (round trip,
 * flush floor, signing) to its first workload.
 */
import { signEnvelope } from '@whombat/core';
import { asc, eq } from 'drizzle-orm';
import { rowToSignedEvent } from '../../../apps/server/src/audit/events.ts';
import { listThreads } from '../../../apps/server/src/chats/read.ts';
import { runLogLines } from '../../../apps/server/src/commands/agent-runs.ts';
import { sendMessage } from '../../../apps/server/src/commands/messages.ts';
import type { CommandDef, CommitOptions, CommitResult } from '../../../apps/server/src/commit/types.ts';
import { burrows, events } from '../../../apps/server/src/db/schema/index.ts';
import { homeOverview } from '../../../apps/server/src/home/overview.ts';
import { loadPrincipalRow } from '../../../apps/server/src/read/principals.ts';
import {
  type BenchmarkOptions,
  measureWorkload,
  quantile,
  type SampleStats,
  summarizeSamples,
  takeMemorySnapshot,
} from '../lib/harness.ts';
import { createPerfDb, diffWalSnapshots, type PerfDbHandle } from '../lib/pg-lease.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';
import {
  type CommitWorld,
  GroupCommitter,
  LeanPipeline,
  nativeKeyFromSeed,
  nativeSignEnvelope,
  openCommitWorld,
} from '../prototypes/01-commit-pipeline.ts';

const VARIANTS = ['baseline', '1a', '1b', '1c'] as const;
type Variant = (typeof VARIANTS)[number];
const variantArg = process.argv[process.argv.indexOf('--variant') + 1];
if (!variantArg || !(VARIANTS as readonly string[]).includes(variantArg)) {
  throw new Error(`--variant must be one of ${VARIANTS.join(', ')}`);
}
const variant = variantArg as Variant;
const quick = process.argv.includes('--quick');
const MODE = 'direct pipeline commit, without the managed-command receipt wrapper';

const OPTS: BenchmarkOptions = quick
  ? { warmupRuns: 2, minSamples: 5, maxSamples: 10, minWallMs: 20, maxWallMs: 3000 }
  : { warmupRuns: 10, minSamples: 40, maxSamples: 300, minWallMs: 2000, maxWallMs: 8000 };

type Committer = <R>(
  def: CommandDef<never, R>,
  input: unknown,
  options: CommitOptions,
) => Promise<CommitResult<R>>;

const rng = new SeededRng(0x01c0ffee);
const payloads: WorkerPayload[] = [];
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Backends report WAL statistics only when idle and then at most every few seconds, so a window's `pg_stat_wal` delta
 * would miss them: every pool connection is told to report at its next idle moment (the sleep spreads the calls over
 * all of them), then the window closes.
 */
async function flushStats(handle: PerfDbHandle): Promise<void> {
  await Promise.all(
    Array.from({ length: 10 }, () => handle.sql`select pg_stat_force_next_flush(), pg_sleep(0.05)`),
  );
  await wait(250);
}

async function lsn(handle: PerfDbHandle): Promise<string> {
  const [row] = await handle.sql<{ l: string }[]>`select pg_current_wal_insert_lsn()::text as l`;
  return row?.l ?? '0/0';
}

async function lsnDiff(handle: PerfDbHandle, from: string, to: string): Promise<number> {
  const [row] = await handle.sql<
    { d: string }[]
  >`select pg_wal_lsn_diff(${to}::pg_lsn, ${from}::pg_lsn)::text as d`;
  return Number(row?.d ?? 0);
}

async function eventCount(handle: PerfDbHandle): Promise<number> {
  const [row] = await handle.sql<{ n: number }[]>`select count(*)::int as n from events`;
  return row?.n ?? 0;
}

/** Times `fn` (one sample = its ops), counting WAL and signed events per committed op over the whole window. */
async function bench(
  world: CommitWorld,
  handle: PerfDbHandle,
  workload: string,
  opsPerSample: number,
  fn: () => Promise<unknown>,
  extra: Record<string, unknown> | (() => Record<string, unknown>) = {},
): Promise<SampleStats> {
  const { services } = world;
  await services.background.settle();
  await flushStats(handle);
  const wal0 = await handle.walSnapshot();
  const lsn0 = await lsn(handle);
  const events0 = await eventCount(handle);
  let ops = 0;
  const stats = await measureWorkload(
    async () => {
      const out = await fn();
      ops += opsPerSample;
      return out;
    },
    {
      ...OPTS,
      unitsPerCall: opsPerSample,
      unitName: 'commits',
      beforeSample: () => services.background.settle(),
    },
  );
  await services.background.settle();
  await flushStats(handle);
  const wal = diffWalSnapshots(wal0, await handle.walSnapshot());
  const lsnBytes = await lsnDiff(handle, lsn0, await lsn(handle));
  const eventsAdded = (await eventCount(handle)) - events0;
  const per = (n: number) => (ops > 0 ? n / ops : 0);
  payloads.push({
    variant,
    workload,
    stats,
    extra: {
      mode: MODE,
      durable: variant !== '1c',
      committedOps: ops,
      walPerCommit: {
        walRecords: per(wal.walRecords),
        walFpi: per(wal.walFpi),
        walBytes: per(wal.walBytes),
        lsnBytes: per(lsnBytes),
        walSync: per(wal.walSync),
        walSyncTimeMs: per(wal.walSyncTimeMs),
      },
      eventsPerCommit: per(eventsAdded),
      durability: handle.durability,
      ...(typeof extra === 'function' ? extra() : extra),
    },
  });
  return stats;
}

function runLogInput(world: CommitWorld, i: number) {
  return { run: world.runNumber, lines: [`$ pnpm test --shard ${i}`, `✓ ${rng.int(1, 400)} passed`] };
}

async function mixedWorkload(
  world: CommitWorld,
  handle: PerfDbHandle,
  commit: Committer,
  extra: () => Record<string, unknown>,
): Promise<void> {
  const { services, burrowId, agentId, personId } = world;
  const [burrow] = await services.db.select().from(burrows).where(eq(burrows.id, burrowId));
  const principal = await loadPrincipalRow(services.db, personId);
  if (!burrow || !principal) throw new Error('The seeded world has no burrow or person');
  const readerMs: number[] = [];
  const readers = 4;
  const read = async () => {
    const t0 = process.hrtime.bigint();
    await Promise.all([
      listThreads(services.db, principal, { limit: 30 }),
      homeOverview(services, { burrow, principal }),
    ]);
    readerMs.push(Number(process.hrtime.bigint() - t0) / 1e6);
  };
  const started = Date.now();
  await bench(
    world,
    handle,
    'mixed8WritersAndReaders',
    8,
    () =>
      Promise.all([
        ...Array.from({ length: 8 }, (_, i) =>
          commit(runLogLines as never, runLogInput(world, i), { burrowId, actorId: agentId }),
        ),
        ...Array.from({ length: readers }, read),
      ]),
    () => ({
      ...extra(),
      pool: 10,
      readersPerSample: readers,
      readerOp: 'listThreads(30) + homeOverview in parallel',
    }),
  );
  const sorted = [...readerMs].sort((a, b) => a - b);
  const stats = summarizeSamples(
    readerMs,
    1,
    readerMs.reduce((a, b) => a + b, 0),
    readerMs[0] ?? 0,
    { count: 0, durationMs: 0 },
    0,
    process.memoryUsage.rss(),
    0,
    takeMemorySnapshot(),
  );
  payloads.push({
    variant,
    workload: 'mixed8Readers',
    stats,
    extra: {
      mode: MODE,
      wallMs: Date.now() - started,
      readerP95Ms: quantile(sorted, 0.95),
      readerP50Ms: quantile(sorted, 0.5),
      note: 'reader latency while 8 run_log writers commit on the same 10-connection pool',
      ...extra(),
    },
  });
}

/** Round trip, read-only transaction, the one-row commit flush floor, and signing per event. */
async function stageProbe(world: CommitWorld, handle: PerfDbHandle): Promise<Record<string, unknown>> {
  const n = quick ? 20 : 200;
  const median = (xs: number[]) =>
    quantile(
      [...xs].sort((a, b) => a - b),
      0.5,
    );
  const time = async (fn: () => Promise<unknown>) => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
      const t0 = process.hrtime.bigint();
      await fn();
      out.push(Number(process.hrtime.bigint() - t0) / 1e6);
    }
    return out;
  };
  await handle.sql.unsafe(
    'create table if not exists perf_flush_probe (id bigserial primary key, v int not null)',
  );
  const rtt = await time(() => handle.sql`select 1`);
  const readTx = await time(() => handle.sql.begin((tx) => tx`select 1`));
  await flushStats(handle);
  const w0 = await handle.walSnapshot();
  const flush = await time(() => handle.sql`insert into perf_flush_probe (v) values (1)`);
  await flushStats(handle);
  const flushWal = diffWalSnapshots(w0, await handle.walSnapshot());

  const [row] = await world.services.db
    .select()
    .from(events)
    .where(eq(events.burrowId, world.burrowId))
    .orderBy(asc(events.seq))
    .limit(1);
  if (!row) throw new Error('The seeded world has no events');
  const envelope = rowToSignedEvent(row);
  const seed = rng.hex(32);
  const native = nativeKeyFromSeed(seed);
  const signN = quick ? 50 : 2000;
  const timeSync = (fn: () => unknown) => {
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < signN; i++) fn();
    return Number(process.hrtime.bigint() - t0) / 1e6 / signN;
  };
  const nobleMs = timeSync(() => signEnvelope(envelope, seed));
  const nativeMs = timeSync(() => nativeSignEnvelope(envelope, native));
  return {
    rttMedianMs: median(rtt),
    readOnlyTxMedianMs: median(readTx),
    oneRowCommitFlushMedianMs: median(flush),
    oneRowCommitWalSyncPerOp: flushWal.walSync / n,
    oneRowCommitWalSyncTimeMsPerOp: flushWal.walSyncTimeMs / n,
    signEventNobleMs: nobleMs,
    signEventNativeMs: nativeMs,
    note: 'command SQL ≈ commit median − walSync per commit × flush floor − events per commit × signing',
  };
}

async function main(): Promise<void> {
  const handle = await createPerfDb('perf_commit', 10);
  const world = await openCommitWorld(handle);
  const { services, burrowId, agentId, personId, conversationId } = world;
  try {
    const durable = variant !== '1c';
    const lean = new LeanPipeline(services, { synchronousCommit: durable ? 'on' : 'off' });
    const group = new GroupCommitter(lean, { coalesce: !durable });
    const commit: Committer =
      variant === 'baseline'
        ? (def, input, options) => services.pipeline.commit(def, input, options)
        : variant === '1a'
          ? (def, input, options) => lean.commit(def, input, options)
          : (def, input, options) => group.commit(def, input, options);
    const leanExtra = (): Record<string, unknown> =>
      variant === 'baseline'
        ? {}
        : {
            leanCumulative: {
              ...lean.stats,
              keyCacheHits: lean.keys?.hits,
              keyCacheMisses: lean.keys?.misses,
            },
            // Batch sizes of this workload only.
            ...(variant === '1a' ? {} : { batchSizes: summarizeBatches(group.batchSizes) }),
            ...(variant === '1c' ? { cell: 'synchronous_commit=off, one event per coalesced range' } : {}),
          };

    const probe = variant === 'baseline' ? { stageProbe: await stageProbe(world, handle) } : {};
    await bench(
      world,
      handle,
      'sendMessage',
      1,
      () =>
        commit(
          sendMessage as never,
          {
            conversationId,
            text: `Invoice check ${rng.hex(4)}: the totals round per line before formatting.`,
          },
          { burrowId, actorId: personId },
        ),
      () => ({ ...probe, ...leanExtra() }),
    );
    if (variant !== 'baseline' && lean.stats.droppedIndexHooks === 0) {
      throw new Error('The in-transaction index never replaced the after-commit index hook');
    }
    group.batchSizes.length = 0;
    await bench(
      world,
      handle,
      'runLogLines',
      1,
      () => commit(runLogLines as never, runLogInput(world, 0), { burrowId, actorId: agentId }),
      leanExtra,
    );
    group.batchSizes.length = 0;
    await bench(
      world,
      handle,
      'concurrent8RunLog',
      8,
      () =>
        Promise.all(
          Array.from({ length: 8 }, (_, i) =>
            commit(runLogLines as never, runLogInput(world, i), { burrowId, actorId: agentId }),
          ),
        ),
      leanExtra,
    );
    group.batchSizes.length = 0;
    await mixedWorkload(world, handle, commit, leanExtra);

    if (variant === '1c') await ceilingCells(world, handle);
  } finally {
    await world.close();
    await handle.drop();
  }
}

function summarizeBatches(sizes: readonly number[]): Record<string, number> {
  if (sizes.length === 0) return { batches: 0 };
  const sorted = [...sizes].sort((a, b) => a - b);
  return {
    batches: sizes.length,
    mean: sizes.reduce((a, b) => a + b, 0) / sizes.length,
    median: quantile(sorted, 0.5),
    max: sorted[sorted.length - 1] ?? 0,
  };
}

/** The four cells, each on its own lean pipeline and group committer, on 8 concurrent run_log writers. */
async function ceilingCells(world: CommitWorld, handle: PerfDbHandle): Promise<void> {
  const { services, burrowId, agentId } = world;
  for (const sync of ['on', 'off'] as const) {
    for (const coalesce of [false, true]) {
      const lean = new LeanPipeline(services, { synchronousCommit: sync });
      const group = new GroupCommitter(lean, { coalesce });
      const cell = `synchronous_commit=${sync}, ${coalesce ? 'one event per coalesced range' : 'one event per call'}`;
      await bench(
        world,
        handle,
        `concurrent8RunLog[sync=${sync},event=${coalesce ? 'coalesced' : 'per-call'}]`,
        8,
        () =>
          Promise.all(
            Array.from({ length: 8 }, (_, i) =>
              group.commit(runLogLines, runLogInput(world, i), { burrowId, actorId: agentId }),
            ),
          ),
        () => ({
          cell,
          durable: sync === 'on',
          batchSizes: summarizeBatches(group.batchSizes),
          lean: { ...lean.stats },
        }),
      );
    }
  }
}

await main();
console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
process.exit(0);
