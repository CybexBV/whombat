/**
 * Path 1 worker: integrated commit pipeline end to end on a disposable, durable Postgres 17 (`PERF_DATABASE_URL`).
 *
 *   --variant baseline  frozen pre-step-8 `BaselinePipeline` (no FIFO queue, no chain-head reuse, no group commit,
 *                       and `postMessage` search indexing deferred to a post-commit `after` hook)
 *   --variant 1a        integrated production `Pipeline` with `groupCommit: false` + in-tx savepoint message indexing
 *   --variant 1b        unmodified default integrated production `services.pipeline` (1a + durable per-call `run_log`
 *                       group commit up to `GROUP_COMMIT_MAX = 12`, one signed audit event per call)
 *   --variant 1c        experimental ceiling probe, NOT durable and NOT in production: `synchronous_commit=off` +
 *                       coalesced `run_log` range events, plus the 2x2 matrix in `ceilingCells`
 *   --quick             a smoke run: few samples
 *
 * Includes both direct `services.pipeline.commit` workloads and the full managed device session path
 * (`TestSessionClient` -> `SessionConnection` -> `SessionDispatcher` -> `CommandReceipts` with both durable receipt
 * writes), plus thread replies and large inputs (`deviceSendLargeMessage` ~29 KiB, `concurrent24RunLog` > 12).
 */
import { hexToBytes, signEnvelope } from '@whombat/core';
import { deserializeIdentity, type Identity } from '@whombat/secure-channel';
import { asc, eq } from 'drizzle-orm';
import { rowToSignedEvent } from '../../../apps/server/src/audit/events.ts';
import { signEnvelopeNative } from '../../../apps/server/src/audit/sign.ts';
import { listThreads } from '../../../apps/server/src/chats/read.ts';
import { runLogLines } from '../../../apps/server/src/commands/agent-runs.ts';
import { registerCommands } from '../../../apps/server/src/commands/index.ts';
import { sendMessage } from '../../../apps/server/src/commands/messages.ts';
import { Pipeline } from '../../../apps/server/src/commit/pipeline.ts';
import type { CommandDef, CommitOptions, CommitResult } from '../../../apps/server/src/commit/types.ts';
import { applianceEndpoints, burrows, events, principals } from '../../../apps/server/src/db/schema/index.ts';
import { homeOverview } from '../../../apps/server/src/home/overview.ts';
import { localId } from '../../../apps/server/src/managed/audit.ts';
import { ManagedRuntime } from '../../../apps/server/src/managed/runtime.ts';
import {
  FakeManager,
  type TestIdentity,
  TestSessionClient,
  testIdentity,
} from '../../../apps/server/src/managed/testing.ts';
import { loadPrincipalRow } from '../../../apps/server/src/read/principals.ts';
import type { Services } from '../../../apps/server/src/services.ts';
import { BaselinePipeline } from '../baselines/01-commit-pipeline-baseline.ts';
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
const DEVICE_MODE =
  'full managed device session path (SessionConnection + SessionDispatcher + CommandReceipts, both receipt writes)';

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

const LARGE_BODY_PREFIX = Array.from(
  { length: 240 },
  (_, i) =>
    `- Paragraph ${i}: Invoice line reconciliation verified rounding, tax code mapping, and ledger totals across EU currencies.`,
).join('\n');

function secureIdentityFromTest(id: TestIdentity): Identity {
  const seed = hexToBytes(id.secretKey);
  const pub = hexToBytes(id.publicKey);
  const pb = new Uint8Array(4 + 64);
  pb[0] = 0x08;
  pb[1] = 0x01;
  pb[2] = 0x12;
  pb[3] = 0x40;
  pb.set(seed, 4);
  pb.set(pub, 36);
  return deserializeIdentity(pb);
}

interface ManagedDevice {
  runtime: ManagedRuntime;
  client: TestSessionClient;
  close: () => Promise<void>;
}

async function openManagedDevice(world: CommitWorld): Promise<ManagedDevice> {
  const cfg = world.services.config as { WHOMBAT_APP_URL?: string };
  cfg.WHOMBAT_APP_URL ??= 'https://app.example.com';
  const appliance = testIdentity();
  const runtime = new ManagedRuntime(world.services, {
    manager: new FakeManager(),
    appliancePeerId: appliance.peerId,
    applianceIdentity: secureIdentityFromTest(appliance),
    ownAddress: { timers: false },
  });
  await runtime.start();
  const [person] = await world.services.db.select().from(principals).where(eq(principals.id, world.personId));
  if (!person?.accountId) throw new Error('Seeded person has no account');
  const device = testIdentity();
  await world.services.db.insert(applianceEndpoints).values({
    id: localId('ep'),
    peerId: device.peerId,
    publicKey: device.publicKey,
    accountId: person.accountId,
    label: 'perf-device',
    platform: 'web',
    enrolledVia: 'pairing',
  });
  const client = new TestSessionClient(runtime, device);
  const welcome = await client.hello();
  if (welcome.t !== 'welcome') throw new Error(`Device hello failed: ${JSON.stringify(welcome)}`);
  return {
    runtime,
    client,
    close: async () => {
      client.close();
      await client.closed.catch(() => {});
      await runtime.close();
    },
  };
}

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
  mode = DIRECT_MODE,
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
      mode,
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
  const nativeMs = timeSync(() => signEnvelopeNative(envelope, seed));
  return {
    rttMedianMs: median(rtt),
    readOnlyTxMedianMs: median(readTx),
    oneRowCommitFlushMedianMs: median(flush),
    oneRowCommitWalSyncPerOp: flushWal.walSync / n,
    oneRowCommitWalSyncTimeMsPerOp: flushWal.walSyncTimeMs / n,
    signEventNobleMs: nobleMs,
    signEventNativeMs: nativeMs,
    note: 'baseline already uses integrated native Ed25519 signing from apps/server/src/audit/sign.ts',
  };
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

async function main(): Promise<void> {
  const handle = await createPerfDb('perf_commit', 10);
  const world = await openCommitWorld(handle);
  const { services, burrowId, agentId, personId, conversationId } = world;
  let device: ManagedDevice | undefined;
  try {
    let baseline: BaselinePipeline | null = null;
    let lean1c: LeanPipeline | null = null;
    let group1c: GroupCommitter | null = null;

    if (variant === 'baseline') {
      baseline = new BaselinePipeline(services);
      registerCommands(baseline as unknown as Pipeline);
      services.pipeline = baseline as unknown as Pipeline;
    } else if (variant === '1a') {
      const leanProd = new Pipeline(services, { groupCommit: false });
      registerCommands(leanProd);
      services.pipeline = leanProd;
    } else if (variant === '1c') {
      // Production `postMessage` already indexes inside `beforeCommit` under a savepoint, so disable `indexInTx`
      // on the prototype to avoid indexing each message twice.
      const backing = services.pipeline;
      lean1c = new LeanPipeline(services, { synchronousCommit: 'off', indexInTx: false });
      group1c = new GroupCommitter(lean1c, { coalesce: true });
      services.pipeline = {
        register: backing.register.bind(backing),
        get: backing.get.bind(backing),
        has: backing.has.bind(backing),
        commit: (cmd, input, opts) => (group1c as GroupCommitter).commit(cmd, input, opts),
        transact: (b, fn) => (lean1c as LeanPipeline).transact(b, fn as never),
        transactAccount: (fn) =>
          (lean1c as LeanPipeline).transact('', (s) => fn(s.tx, s)).then((r) => r.result),
      } as Services['pipeline'];
    }
    // variant === '1b' uses the unmodified default `services.pipeline`.

    device = await openManagedDevice(world);
    const client = device.client;

    const commit: Committer = (def, input, options) => services.pipeline.commit(def, input, options);
    const variantExtra = (): Record<string, unknown> => {
      if (variant === 'baseline' && baseline)
        return { deferredIndexHooks: baseline.stats.deferredIndexHooks };
      if (variant === '1c' && lean1c && group1c) {
        return {
          cell: 'synchronous_commit=off, one event per coalesced range (experimental, not durable)',
          batchSizes: summarizeBatches(group1c.batchSizes),
          leanCumulative: { ...lean1c.stats },
        };
      }
      return { integrated: true, groupCommit: variant === '1b' };
    };

    const probe = variant === 'baseline' ? { stageProbe: await stageProbe(world, handle) } : {};

    // Seed one root message for the thread reply workloads.
    const rootRes = await commit(
      sendMessage as never,
      { conversationId, text: 'Thread root for commit pipeline reply benchmark.' },
      { burrowId, actorId: personId },
    );
    if (rootRes.status !== 'ok') throw new Error(`Failed to create root message: ${rootRes.status}`);
    const threadRootId = (rootRes.result as { id: string }).id;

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
      () => ({ ...probe, ...variantExtra() }),
    );
    if (baseline && baseline.stats.deferredIndexHooks === 0) {
      throw new Error('BaselinePipeline never deferred postMessage indexing back to an after-commit hook');
    }

    await bench(
      world,
      handle,
      'sendReply',
      1,
      () =>
        commit(
          sendMessage as never,
          {
            conversationId,
            threadRootId,
            text: `Reply check ${rng.hex(4)}: confirmed rounding against the VAT summary.`,
          },
          { burrowId, actorId: personId },
        ),
      variantExtra,
    );

    const [burrowRow] = await services.db
      .select({ slug: burrows.slug })
      .from(burrows)
      .where(eq(burrows.id, burrowId));
    const burrowSlug = burrowRow?.slug ?? 'burrow-hq';

    const sendViaDevice = async (text: string, replyTo?: string) => {
      client.received.length = 0;
      const id = client.newId();
      const ans = await client.request(
        'messages.send',
        {
          params: { burrow: burrowSlug, conversationId },
          body: { text, ...(replyTo ? { threadRootId: replyTo } : {}) },
        },
        { id },
      );
      if (ans.t !== 'result') throw new Error(`Device messages.send failed: ${JSON.stringify(ans)}`);
      if (!client.received.some((m) => m.t === 'accepted' && m.id === id)) {
        throw new Error(`Device messages.send did not emit accepted frame for ${id}`);
      }
      return ans;
    };

    await bench(
      world,
      handle,
      'deviceSendMessage',
      1,
      () => sendViaDevice(`Device invoice check ${rng.hex(4)}: totals verified before sending.`),
      variantExtra,
      DEVICE_MODE,
    );

    await bench(
      world,
      handle,
      'deviceSendReply',
      1,
      () =>
        sendViaDevice(`Device reply check ${rng.hex(4)}: confirmed rounding on the VAT line.`, threadRootId),
      variantExtra,
      DEVICE_MODE,
    );

    await bench(
      world,
      handle,
      'deviceSendLargeMessage',
      1,
      () => sendViaDevice(`Large device report ${rng.hex(4)}\n${LARGE_BODY_PREFIX}`),
      () => ({ ...variantExtra(), payloadBytes: Buffer.byteLength(LARGE_BODY_PREFIX) }),
      DEVICE_MODE,
    );

    if (group1c) group1c.batchSizes.length = 0;
    await bench(
      world,
      handle,
      'runLogLines',
      1,
      () => commit(runLogLines as never, runLogInput(world, 0), { burrowId, actorId: agentId }),
      variantExtra,
    );

    if (group1c) group1c.batchSizes.length = 0;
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
      variantExtra,
    );

    if (group1c) group1c.batchSizes.length = 0;
    await bench(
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
    );

    if (group1c) group1c.batchSizes.length = 0;
    await mixedWorkload(world, handle, commit, variantExtra);

    if (variant === '1c') await ceilingCells(world, handle);
  } finally {
    await device?.close();
    await world.close();
    await handle.drop();
  }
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
