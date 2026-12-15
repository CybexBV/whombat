/**
 * Path 1 worker: the commit pipeline end to end on a disposable, durable Postgres 17 (`PERF_DATABASE_URL`).
 *
 *   --variant baseline  frozen pre-step-8 `BaselinePipeline` (no FIFO queue, no in-tx chain cursor,
 *                       sequential burrow/actor reads, no group commit, awaited post-commit `indexMessage`)
 *   --variant 1a        integrated production `Pipeline` with `{ groupCommit: false }` (durable, in-tx
 *                       savepoint `indexMessage`, per-burrow FIFO queue, in-tx `ChainCursor`, parallel reads)
 *   --variant 1b        default integrated production `services.pipeline` (`groupCommit: true`, durable,
 *                       packing consecutive queued `run_log` commits up to 12 with one audit event per call)
 *   --variant 1c        experimental ceiling probe, NOT durable and NOT shipped: `synchronous_commit=off`
 *                       and coalesced `run.log` range events, plus the 2x2 durability/coalescing matrix
 *   --quick             a smoke run: few samples
 *
 * Every variant reports the shared workloads (`sendMessage`, `deviceSendMessage`, `sendMessageLarge`,
 * `runLogLines`, `runLogLinesLarge`, `concurrent8RunLog`, `concurrent24RunLog`, `mixed8WritersAndReaders`,
 * `mixed8Readers`) with WAL and signed events per commit in `extra`.
 */
import { signEnvelope } from '@whombat/core';
import { asc, eq } from 'drizzle-orm';
import { rowToSignedEvent } from '../../../apps/server/src/audit/events.ts';
import { signEnvelopeNative } from '../../../apps/server/src/audit/sign.ts';
import { listThreads } from '../../../apps/server/src/chats/read.ts';
import { runLogLines } from '../../../apps/server/src/commands/agent-runs.ts';
import { registerCommands } from '../../../apps/server/src/commands/index.ts';
import { sendMessage } from '../../../apps/server/src/commands/messages.ts';
import { Pipeline } from '../../../apps/server/src/commit/pipeline.ts';
import type { CommandDef, CommitOptions, CommitResult } from '../../../apps/server/src/commit/types.ts';
import { burrows, events, searchDocuments } from '../../../apps/server/src/db/schema/index.ts';
import { homeOverview } from '../../../apps/server/src/home/overview.ts';
import { loadPrincipalRow } from '../../../apps/server/src/read/principals.ts';
import {
  BaselinePipeline,
  type DeviceSessionHandle,
  openDeviceSession,
} from '../baselines/01-commit-pipeline-baseline.ts';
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
const DIRECT_MODE = 'direct pipeline commit, without the managed-command receipt wrapper';
const DEVICE_MODE = 'full managed device session (messages.send with both receipt writes and read-back)';

const OPTS: BenchmarkOptions = quick
  ? { warmupRuns: 2, minSamples: 5, maxSamples: 10, minWallMs: 20, maxWallMs: 3000 }
  : { warmupRuns: 10, minSamples: 40, maxSamples: 300, minWallMs: 2000, maxWallMs: 8000 };

const LARGE_MESSAGE_BODY = Array.from(
  { length: 400 },
  (_, i) =>
    `Line ${String(i + 1).padStart(3, '0')}: quarterly ledger reconciliation check passed for item group.`,
).join('\n');

const LARGE_LOG_LINES = Array.from(
  { length: 50 },
  (_, i) =>
    `✓ shard ${String(i + 1).padStart(2, '0')} integration suite completed 128 checks without regression or unexpected warnings in module batch ${i % 7}`,
);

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
 * would miss them: every pool connection is told to report at its next idle moment, then the window closes.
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

async function eventCount(handle: PerfDbHandle, type?: string): Promise<number> {
  const [row] = type
    ? await handle.sql<{ n: number }[]>`select count(*)::int as n from events where type = ${type}`
    : await handle.sql<{ n: number }[]>`select count(*)::int as n from events`;
  return row?.n ?? 0;
}

async function completedReceiptCount(handle: PerfDbHandle): Promise<number> {
  const [row] = await handle.sql<
    { n: number }[]
  >`select count(*)::int as n from command_receipts where state = 'completed'`;
  return row?.n ?? 0;
}

interface BenchResult {
  stats: SampleStats;
  ops: number;
  eventsAdded: number;
  typedEventsAdded: number;
  receiptsAdded: number;
}

/** Times `fn` (one sample = its ops), counting WAL, signed events and receipts per committed op. */
async function bench(
  world: CommitWorld,
  handle: PerfDbHandle,
  workload: string,
  opsPerSample: number,
  fn: () => Promise<unknown>,
  extra: Record<string, unknown> | (() => Record<string, unknown>) = {},
  mode = DIRECT_MODE,
  expectedEventType?: string,
): Promise<BenchResult> {
  const { services } = world;
  await services.background.settle();
  await flushStats(handle);
  const wal0 = await handle.walSnapshot();
  const lsn0 = await lsn(handle);
  const events0 = await eventCount(handle);
  const typed0 = expectedEventType ? await eventCount(handle, expectedEventType) : events0;
  const receipts0 = await completedReceiptCount(handle);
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
  const typedEventsAdded =
    (expectedEventType ? await eventCount(handle, expectedEventType) : await eventCount(handle)) - typed0;
  const receiptsAdded = (await completedReceiptCount(handle)) - receipts0;
  const per = (n: number) => (ops > 0 ? n / ops : 0);
  payloads.push({
    variant,
    workload,
    stats,
    extra: {
      mode,
      durable: variant !== '1c',
      auditPerCall: variant !== '1c',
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
      ...(expectedEventType ? { [`${expectedEventType}PerCommit`]: per(typedEventsAdded) } : {}),
      ...(receiptsAdded > 0 ? { receiptsPerCommit: per(receiptsAdded) } : {}),
      durability: handle.durability,
      ...(typeof extra === 'function' ? extra() : extra),
    },
  });
  return { stats, ops, eventsAdded, typedEventsAdded, receiptsAdded };
}

function runLogInput(world: CommitWorld, i: number) {
  return { run: world.runNumber, lines: [`$ pnpm test --shard ${i}`, `✓ ${rng.int(1, 400)} passed`] };
}

function assertOneEventPerCall(workload: string, res: BenchResult): void {
  if (variant === '1c') return;
  if (res.typedEventsAdded !== res.ops) {
    throw new Error(
      `${workload} (${variant}): expected strictly 1 audit event per call (${res.ops}), got ${res.typedEventsAdded}`,
    );
  }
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
  const mixedRes = await bench(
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
    DIRECT_MODE,
    'run.log',
  );
  assertOneEventPerCall('mixed8WritersAndReaders', mixedRes);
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
      mode: DIRECT_MODE,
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
  const signN = quick ? 50 : 2000;
  const timeSync = (fn: () => unknown) => {
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < signN; i++) fn();
    return Number(process.hrtime.bigint() - t0) / 1e6 / signN;
  };
  const nobleMs = timeSync(() => signEnvelope(envelope, seed));
  // Warm the native signer cache once before timing (matches Path 06 already in production).
  signEnvelopeNative(envelope, seed);
  const nativeMs = timeSync(() => signEnvelopeNative(envelope, seed));
  return {
    rttMedianMs: median(rtt),
    readOnlyTxMedianMs: median(readTx),
    oneRowCommitFlushMedianMs: median(flush),
    oneRowCommitWalSyncPerOp: flushWal.walSync / n,
    oneRowCommitWalSyncTimeMsPerOp: flushWal.walSyncTimeMs / n,
    signEventNobleMs: nobleMs,
    signEventNativeMs: nativeMs,
    note: 'baseline already includes Path 06 native OpenSSL Ed25519 signing from main',
  };
}

async function runDeviceSendBench(
  world: CommitWorld,
  handle: PerfDbHandle,
  device: DeviceSessionHandle,
  extra: () => Record<string, unknown>,
): Promise<void> {
  const { client } = device;
  const res = await bench(
    world,
    handle,
    'deviceSendMessage',
    1,
    async () => {
      client.received.length = 0;
      const answer = await client.request('messages.send', {
        params: { burrow: 'burrow-hq', conversationId: world.conversationId },
        body: { text: `Device check ${rng.hex(4)}: totals round per line before formatting.` },
      });
      if (answer.t !== 'result') throw new Error(`device messages.send failed: ${JSON.stringify(answer)}`);
      const acceptedIdx = client.received.findIndex((m) => m.t === 'accepted');
      const resultIdx = client.received.indexOf(answer);
      if (acceptedIdx < 0 || acceptedIdx >= resultIdx) {
        throw new Error('device messages.send did not deliver accepted before result');
      }
      client.received.length = 0;
      return answer;
    },
    extra,
    DEVICE_MODE,
    'message.posted',
  );
  assertOneEventPerCall('deviceSendMessage', res);
  if (res.receiptsAdded !== res.ops) {
    throw new Error(
      `deviceSendMessage (${variant}): expected ${res.ops} completed command_receipts, got ${res.receiptsAdded}`,
    );
  }
}

async function main(): Promise<void> {
  const handle = await createPerfDb('perf_commit', 10);
  const world = await openCommitWorld(handle);
  const { services, burrowId, agentId, personId, conversationId } = world;
  const origPipeline = services.pipeline;
  const device = await openDeviceSession(services, personId);
  try {
    const baseline = variant === 'baseline' ? new BaselinePipeline(services) : null;
    if (baseline) registerCommands(baseline as unknown as Pipeline);
    const pipeline1a = variant === '1a' ? new Pipeline(services, { groupCommit: false }) : null;
    if (pipeline1a) registerCommands(pipeline1a);
    // `indexInTx: false` because production `postMessage` already indexes inside the transaction.
    const lean1c =
      variant === '1c' ? new LeanPipeline(services, { synchronousCommit: 'off', indexInTx: false }) : null;
    const group1c = lean1c ? new GroupCommitter(lean1c, { coalesce: true }) : null;

    // Prime the seeded run's linked plan step followKey once before timing run_log so the first sample
    // does not include a one-time `plan.updated` side effect.
    await origPipeline.commit(
      runLogLines,
      { run: world.runNumber, lines: ['prime-plan-follow'] },
      { burrowId, actorId: agentId },
    );

    if (baseline) services.pipeline = baseline as unknown as Pipeline;
    else if (pipeline1a) services.pipeline = pipeline1a;
    else if (group1c && lean1c) {
      services.pipeline = Object.assign(Object.create(origPipeline) as Pipeline, {
        commit: (def: CommandDef, input: unknown, options: CommitOptions) =>
          group1c.commit(def, input, options),
        transact: <R>(bid: string, fn: (session: never) => Promise<R>) => lean1c.transact(bid, fn as never),
      });
    }

    const commit: Committer = (def, input, options) => services.pipeline.commit(def, input, options);
    const variantExtra = (): Record<string, unknown> => {
      if (baseline) return { baselineStats: { ...baseline.stats }, implementation: 'frozen-pre-step-8' };
      if (pipeline1a) return { implementation: 'production-pipeline-1a-no-group-commit' };
      if (variant === '1b') return { implementation: 'production-pipeline-1b-default' };
      return {
        implementation: 'experimental-1c-prototype-not-shipped',
        batchSizes: summarizeBatches(group1c?.batchSizes ?? []),
        cell: 'synchronous_commit=off, one event per coalesced range',
      };
    };

    const probe = variant === 'baseline' ? { stageProbe: await stageProbe(world, handle) } : {};
    let lastSentId = '';
    const sendRes = await bench(
      world,
      handle,
      'sendMessage',
      1,
      async () => {
        const r = await commit(
          sendMessage as never,
          {
            conversationId,
            text: `Invoice check ${rng.hex(4)}: the totals round per line before formatting.`,
          },
          { burrowId, actorId: personId },
        );
        if (r.status === 'ok') lastSentId = (r.result as { id: string }).id;
        return r;
      },
      () => ({ ...probe, ...variantExtra() }),
      DIRECT_MODE,
      'message.posted',
    );
    assertOneEventPerCall('sendMessage', sendRes);
    if (baseline && baseline.stats.deferredIndexHooks === 0) {
      throw new Error('BaselinePipeline never intercepted indexPostedMessages');
    }
    const [indexed] = await services.db
      .select({ id: searchDocuments.id })
      .from(searchDocuments)
      .where(eq(searchDocuments.id, lastSentId));
    if (!indexed) throw new Error(`Last sent message ${lastSentId} missing from search_documents`);

    await runDeviceSendBench(world, handle, device, variantExtra);

    const largeSendRes = await bench(
      world,
      handle,
      'sendMessageLarge',
      1,
      () =>
        commit(
          sendMessage as never,
          { conversationId, text: `Large batch ${rng.hex(4)}\n${LARGE_MESSAGE_BODY}` },
          { burrowId, actorId: personId },
        ),
      () => ({ ...variantExtra(), bytes: Buffer.byteLength(LARGE_MESSAGE_BODY, 'utf8') }),
      DIRECT_MODE,
      'message.posted',
    );
    assertOneEventPerCall('sendMessageLarge', largeSendRes);

    if (group1c) group1c.batchSizes.length = 0;
    const logRes = await bench(
      world,
      handle,
      'runLogLines',
      1,
      () => commit(runLogLines as never, runLogInput(world, 0), { burrowId, actorId: agentId }),
      variantExtra,
      DIRECT_MODE,
      'run.log',
    );
    assertOneEventPerCall('runLogLines', logRes);

    if (group1c) group1c.batchSizes.length = 0;
    const largeLogRes = await bench(
      world,
      handle,
      'runLogLinesLarge',
      1,
      () =>
        commit(
          runLogLines as never,
          { run: world.runNumber, lines: LARGE_LOG_LINES },
          { burrowId, actorId: agentId },
        ),
      () => ({ ...variantExtra(), linesPerCall: LARGE_LOG_LINES.length }),
      DIRECT_MODE,
      'run.log',
    );
    assertOneEventPerCall('runLogLinesLarge', largeLogRes);

    if (group1c) group1c.batchSizes.length = 0;
    const conc8Res = await bench(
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
      variantExtra,
      DIRECT_MODE,
      'run.log',
    );
    assertOneEventPerCall('concurrent8RunLog', conc8Res);

    if (group1c) group1c.batchSizes.length = 0;
    const conc24Res = await bench(
      world,
      handle,
      'concurrent24RunLog',
      24,
      () =>
        Promise.all(
          Array.from({ length: 24 }, (_, i) =>
            commit(runLogLines as never, runLogInput(world, i), { burrowId, actorId: agentId }),
          ),
        ),
      variantExtra,
      DIRECT_MODE,
      'run.log',
    );
    assertOneEventPerCall('concurrent24RunLog', conc24Res);

    if (group1c) group1c.batchSizes.length = 0;
    await mixedWorkload(world, handle, commit, variantExtra);

    if (variant === '1c') await ceilingCells(world, handle);
  } finally {
    services.pipeline = origPipeline;
    await device.close();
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
      const lean = new LeanPipeline(services, { synchronousCommit: sync, indexInTx: false });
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
