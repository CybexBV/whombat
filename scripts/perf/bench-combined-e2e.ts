/**
 * Combined cross-path end-to-end ABBA/BAAB benchmark & equivalence check comparing the pre-project
 * baseline stack (`711b14c57c`, before steps 1-9) against the integrated build (`HEAD`) on the two
 * stacks where individual per-step workers overlapped earlier optimizations:
 *
 * - Stack A (Postgres 17, Unix socket, `fsync=on`, `NODE_ENV=production` — Paths 01 + 06 + 08):
 *   - `baseline`: `BaselinePipeline` (pre-step-8) + pre-Path-06 Noble Ed25519 / JCS signing
 *     (via esbuild `apps/server/src/audit/sign.ts` shim) + pre-`0136` schema (4 Path 08 indexes dropped)
 *     + pre-step-7 `unreadRootIdsBaseline` / `personUnreadCountsBaseline` / `searchBaseline`.
 *   - `integrated`: default production `services.pipeline` (`groupCommit: true`, in-tx savepoint indexing,
 *     per-burrow FIFO, `ChainCursor`) + native OpenSSL `appendEventNative` / `canonicalEnvelope` +
 *     migrated `0136` indexes + integrated `unreadRootIds` / `personUnreadCounts` / `search`.
 *
 * - Stack B (CPU, `NODE_ENV=production`, `z.config({ jitless: true })` — Paths 02 + 03 + 04 + 12):
 *   - `baseline`: `localizeTreeBaseline` (NL) -> `encodeSessionMessageBaseline` -> raw DEFLATE (level 1)
 *     -> `secureByteStreamBaseline` (512 B chunks, OpenSSL<->OpenSSL) -> `inflateRawLimitedBaseline`
 *     -> `decodeApplianceMessageBaseline` (`jitless`) -> `inboxRowsBaseline` (NL) + `mergeLogLinesBaseline`.
 *   - `integrated`: `localizeTree` / `localizeTreeUncached` -> `encodeSessionMessage` -> raw DEFLATE (level 1)
 *     -> `secureByteStream` (512 B coalesced) -> `inflateRawLimited` (portable client)
 *     -> `decodeApplianceMessage` (`jitless`) -> `inboxRows` + `mergeLogLines`.
 *   - Client labels stay strictly `node-v8-web` (never extrapolated to mobile Hermes).
 *
 * Usage:
 *   PERF_DATABASE_URL=... pnpm exec tsx scripts/perf/bench-combined-e2e.ts [--rounds 5] [--quick] [--skip-pg] [--check] [--out results.json]
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, tmpdir, totalmem } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  compareProcessMedians,
  measureSyncWorkload,
  measureWorkload,
  quantile,
  type SampleStats,
} from './lib/harness.ts';
import { SeededRng } from './lib/prng.ts';
import { runWorkerProcess, type WorkerPayload } from './lib/runner-process.ts';

const execFileAsync = promisify(execFile);
const REPO_ROOT = realpathSync(resolve(import.meta.dirname, '../..'));
const SELF_PATH = realpathSync(fileURLToPath(import.meta.url));
const MiB = 1024 * 1024;

interface EsbuildLike {
  build(options: Record<string, unknown>): Promise<unknown>;
}

interface PluginBuild {
  onLoad(options: { filter: RegExp }, cb: (args: { path: string }) => unknown): void;
}

function loadEsbuild(): EsbuildLike {
  const fromHere = createRequire(import.meta.url);
  return createRequire(fromHere.resolve('tsx'))('esbuild') as EsbuildLike;
}

const BANNER = [
  "import { createRequire as __pfCreateRequire } from 'node:module';",
  "import { fileURLToPath as __pfFileURLToPath } from 'node:url';",
  "import { dirname as __pfDirname } from 'node:path';",
  'const require = __pfCreateRequire(import.meta.url);',
  'const __pfModuleFile = __pfFileURLToPath(import.meta.url);',
  'const __pfModuleDir = __pfDirname(__pfModuleFile);',
].join('\n');

const LOADERS: Record<string, string> = {
  '.ts': 'ts',
  '.mts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js',
  '.mjs': 'js',
};

const WORKSPACE_NODE_PATHS = [
  join(REPO_ROOT, 'apps/server/node_modules'),
  join(REPO_ROOT, 'packages/client/node_modules'),
  join(REPO_ROOT, 'packages/protocol/node_modules'),
  join(REPO_ROOT, 'packages/secure-channel/node_modules'),
  join(REPO_ROOT, 'packages/digger/node_modules'),
  join(REPO_ROOT, 'packages/core/node_modules'),
  join(REPO_ROOT, 'node_modules'),
];

const AUDIT_SIGN_PATH = realpathSync(join(REPO_ROOT, 'apps/server/src/audit/sign.ts'));

/** Redirects server audit signing to pre-Path-06 Noble Ed25519 + JCS for the Stack A baseline bundle. */
function makeNobleSignShim(): string {
  const baselineImport = JSON.stringify(
    join(REPO_ROOT, 'scripts/perf/baselines/06-audit-crypto-baseline.ts'),
  );
  const cryptoImport = JSON.stringify(join(REPO_ROOT, 'packages/core/src/audit/crypto.ts'));
  return [
    `import { appendEventBaseline, hashEnvelopeBaseline, signEnvelopeBaseline } from ${baselineImport};`,
    `import { signBytes } from ${cryptoImport};`,
    'export function clearNativeSignerCache() {}',
    'export function nativeSignerCacheSize() { return 0; }',
    'export const signBytesNative = signBytes;',
    'export function hashEnvelopeNative(envelope) { return Buffer.from(hashEnvelopeBaseline(envelope), "hex"); }',
    'export const signEnvelopeNative = signEnvelopeBaseline;',
    'export const appendEventNative = appendEventBaseline;',
  ].join('\n');
}

async function bundleSelf(overrideNobleSign: boolean): Promise<{ bundlePath: string; cleanup: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), 'wb-perf-combined-'));
  const outfile = join(dir, overrideNobleSign ? 'combined-baseline.mjs' : 'combined-integrated.mjs');
  const plugin = {
    name: 'combined-perf-loader',
    setup(build: PluginBuild) {
      build.onLoad({ filter: /\.(m?ts|tsx|m?js)$/ }, ({ path }) => {
        if (path.includes('/node_modules/')) return undefined;
        let real = path;
        try {
          real = realpathSync(path);
        } catch {
          // keep path
        }
        if (overrideNobleSign && real === AUDIT_SIGN_PATH) {
          return { contents: makeNobleSignShim(), loader: 'js' };
        }
        const text = readFileSync(path, 'utf8');
        if (
          !text.includes('import.meta.url') &&
          !text.includes('import.meta.dirname') &&
          !text.includes('import.meta.filename')
        ) {
          return undefined;
        }
        const dirPath = resolve(path, '..');
        return {
          contents: text
            .replaceAll('import.meta.url', JSON.stringify(pathToFileURL(path).href))
            .replaceAll('import.meta.dirname', JSON.stringify(dirPath))
            .replaceAll('import.meta.filename', JSON.stringify(path)),
          loader: LOADERS[extname(path)],
        };
      });
    },
  };
  await loadEsbuild().build({
    entryPoints: [SELF_PATH],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    nodePaths: WORKSPACE_NODE_PATHS,
    banner: { js: BANNER },
    define: { __filename: '__pfModuleFile', __dirname: '__pfModuleDir' },
    external: ['node-pty', '@1password/sdk', '@1password/sdk-core', '@anthropic-ai/claude-code'],
    plugins: [plugin],
    logLevel: 'error',
  });
  return { bundlePath: outfile, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function stableUnreadJson(
  map: Map<string, { unread: number; mentions: number; total?: number }>,
): Array<[string, unknown]> {
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

/* Stack A worker (Paths 01 + 06 + 08 on isolated PG17) -------------------------------------------------------- */

async function runStackAWorker(variant: 'baseline' | 'integrated', quick: boolean, checkOnly: boolean) {
  process.env.WB_PERF_IMPORT_ONLY = '1';
  const [
    { asc, eq, gt },
    { verifyChain },
    { rowToSignedEvent },
    { unreadRootIds },
    { runLogLines },
    { registerCommands },
    { sendMessage },
    { burrows, events, searchDocuments },
    { personUnreadCounts },
    { loadPrincipalRow },
    { search },
    { BaselinePipeline, openDeviceSession },
    { ALL_STEP7_INDEXES, dropIndexes, personUnreadCountsBaseline, searchBaseline, unreadRootIdsBaseline },
    { createPerfDb, diffWalSnapshots },
    { seedChatsWorld },
    { openCommitWorld },
  ] = await Promise.all([
    import('drizzle-orm'),
    import('../../packages/core/src/audit/chain.ts'),
    import('../../apps/server/src/audit/events.ts'),
    import('../../apps/server/src/chats/unread.ts'),
    import('../../apps/server/src/commands/agent-runs.ts'),
    import('../../apps/server/src/commands/index.ts'),
    import('../../apps/server/src/commands/messages.ts'),
    import('../../apps/server/src/db/schema/index.ts'),
    import('../../apps/server/src/read/conversations.ts'),
    import('../../apps/server/src/read/principals.ts'),
    import('../../apps/server/src/read/search.ts'),
    import('./baselines/01-commit-pipeline-baseline.ts'),
    import('./baselines/08-postgres-chats-search-baseline.ts'),
    import('./lib/pg-lease.ts'),
    import('./paths/08-postgres-chats-search.ts'),
    import('./prototypes/01-commit-pipeline.ts'),
  ]);

  const handle = await createPerfDb('wb_perf_comb_a', 10);
  if (variant === 'baseline') {
    await dropIndexes(handle.sql, ALL_STEP7_INDEXES);
  }
  const commitWorld = await openCommitWorld(handle);
  const { services, burrowId, personId, agentId, runNumber } = commitWorld;
  const origPipeline = services.pipeline;
  const device = await openDeviceSession(services, personId);
  const payloads: WorkerPayload[] = [];
  const rng = new SeededRng(0xc0ab0106);
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const flushStats = async () => {
    await Promise.all(
      Array.from({ length: 10 }, () => handle.sql`select pg_stat_force_next_flush(), pg_sleep(0.05)`),
    );
    await wait(250);
  };

  try {
    const scale = checkOnly || quick ? 0.25 : 1;
    const chats = await seedChatsWorld(handle.sql, { scale, seed: 8 });
    await handle.vacuumAnalyze();

    if (variant === 'baseline') {
      const base = new BaselinePipeline(services);
      registerCommands(base as unknown as typeof origPipeline);
      services.pipeline = base as unknown as typeof origPipeline;
    }

    // Prime one run_log so linked plan follow does not skew the first timed sample.
    await origPipeline.commit(
      runLogLines,
      { run: runNumber, lines: ['prime-combined'] },
      { burrowId, actorId: agentId },
    );

    const [burrow] = await services.db.select().from(burrows).where(eq(burrows.id, burrowId));
    const owner = await loadPrincipalRow(services.db, chats.owner);
    if (!burrow || !owner) throw new Error('Missing seeded burrow or owner');
    const fixedNow = new Date('2026-12-15T12:00:00.000Z');

    const readUnreadRoots = () =>
      variant === 'baseline'
        ? unreadRootIdsBaseline(services.db, chats.behind, chats.team)
        : unreadRootIds(services.db, chats.behind, chats.team);
    const readPersonCounts = () =>
      variant === 'baseline'
        ? personUnreadCountsBaseline(services.db, burrowId, chats.team, null)
        : personUnreadCounts(services.db, burrowId, chats.team, null);
    const readSearch = (q: string) =>
      variant === 'baseline'
        ? searchBaseline(services.db, owner, burrow, { q, type: 'all', limit: 20, locale: 'en' }, fixedNow)
        : search(services.db, owner, burrow, { q, type: 'all', limit: 20, locale: 'en' }, fixedNow);

    // Deterministic equivalence snapshot before timing writes mutate the team channel.
    const roots0 = [...(await readUnreadRoots())].sort();
    const counts0 = stableUnreadJson(await readPersonCounts());
    const sel0 = await readSearch('kubernetes');
    const broad0 = await readSearch('team');
    let invalidRejected = false;
    try {
      const bad = await services.pipeline.commit(
        sendMessage as never,
        { conversationId: chats.team, text: '   ' },
        { burrowId, actorId: personId },
      );
      invalidRejected = bad.status !== 'ok';
    } catch {
      invalidRejected = true;
    }
    if (!invalidRejected) throw new Error(`${variant}: blank sendMessage was not rejected`);

    const parityDigest = sha256Hex(
      JSON.stringify({
        roots: roots0,
        counts: counts0,
        selCounts: sel0.counts,
        selIds: sel0.results.map((r) => r.id),
        broadCounts: broad0.counts,
        broadIds: broad0.results.map((r) => r.id),
        invalidRejected,
      }),
    );

    const maxSeqBefore =
      (await services.db.select({ seq: events.seq }).from(events).orderBy(asc(events.seq))).at(-1)?.seq ?? 0;

    if (checkOnly) {
      const sendRes = await services.pipeline.commit(
        sendMessage as never,
        { conversationId: chats.team, text: 'Combined check unique marker xylophone-991.' },
        { burrowId, actorId: personId },
      );
      if (sendRes.status !== 'ok') throw new Error(`${variant}: sendMessage failed in --check`);
      const sentId = (sendRes.result as { id: string }).id;
      const [doc] = await services.db
        .select({ id: searchDocuments.id })
        .from(searchDocuments)
        .where(eq(searchDocuments.id, sentId));
      if (!doc) throw new Error(`${variant}: sent message missing from search_documents`);
      const logs = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          services.pipeline.commit(
            runLogLines as never,
            { run: runNumber, lines: [`check line ${i}`] },
            { burrowId, actorId: agentId },
          ),
        ),
      );
      if (logs.some((r) => r.status !== 'ok')) throw new Error(`${variant}: concurrent8RunLog failed`);
      const devAnswer = await device.client.request('messages.send', {
        params: { burrow: 'burrow-hq', conversationId: chats.team },
        body: { text: 'Combined device check message.' },
      });
      if (devAnswer.t !== 'result') throw new Error(`${variant}: device messages.send failed`);

      const allRows = await services.db.select().from(events).orderBy(asc(events.seq));
      const newRows = allRows.filter((r) => r.seq > maxSeqBefore);
      const chainRes = verifyChain(allRows.map(rowToSignedEvent));
      if (!chainRes.ok) throw new Error(`${variant}: verifyChain failed: ${JSON.stringify(chainRes)}`);
      const postSel = await readSearch('xylophone-991');
      if (!postSel.results.some((r) => r.id === sentId)) {
        throw new Error(`${variant}: newly posted message not returned by exact search`);
      }
      const afterDigest = sha256Hex(
        JSON.stringify({
          newEventTypes: newRows.map((r) => r.type).sort(),
          foundAfterSend: true,
        }),
      );
      const { nativeSignerCacheSize } = await import('../../apps/server/src/audit/sign.ts');
      const signerCacheSize = nativeSignerCacheSize();
      if (variant === 'baseline' && signerCacheSize !== 0) {
        throw new Error(`baseline expected Noble shim (nativeSignerCacheSize=0), got ${signerCacheSize}`);
      }
      if (variant === 'integrated' && signerCacheSize <= 0) {
        throw new Error(`integrated expected native OpenSSL signer cache > 0, got ${signerCacheSize}`);
      }
      console.log(
        `__CHECK_JSON__${JSON.stringify({
          stack: 'A',
          variant,
          ok: true,
          parityDigest,
          afterDigest,
          newEventCount: newRows.length,
          signerCacheSize,
        })}`,
      );
      return;
    }

    // Warm each pool connection past Postgres's 5-execution generic-plan threshold.
    for (let i = 0; i < 6; i++) {
      await Promise.all([
        readUnreadRoots(),
        readPersonCounts(),
        readSearch('kubernetes'),
        readSearch('team'),
      ]);
    }

    const opts = quick
      ? { warmupRuns: 2, minSamples: 5, maxSamples: 8, minWallMs: 20, maxWallMs: 2000 }
      : { warmupRuns: 8, minSamples: 25, maxSamples: 120, minWallMs: 1500, maxWallMs: 6000 };

    const countEvents = async () =>
      (await services.db.select({ id: events.id }).from(events).where(gt(events.seq, maxSeqBefore))).length;
    const countTyped = async (type: string) => {
      const [row] = await handle.sql<
        { n: number }[]
      >`select count(*)::int as n from events where type = ${type}`;
      return row?.n ?? 0;
    };
    const countReceipts = async () => {
      const [row] = await handle.sql<
        { n: number }[]
      >`select count(*)::int as n from command_receipts where state = 'completed'`;
      return row?.n ?? 0;
    };

    const benchOp = async (
      workload: string,
      opsPerSample: number,
      eventType: string | null,
      fn: () => Promise<unknown>,
      extra: Record<string, unknown> = {},
    ) => {
      await services.background.settle();
      await flushStats();
      const wal0 = await handle.walSnapshot();
      const typed0 = eventType ? await countTyped(eventType) : 0;
      const rcpt0 = await countReceipts();
      let ops = 0;
      const stats = await measureWorkload(
        async () => {
          const out = await fn();
          ops += opsPerSample;
          return out;
        },
        {
          ...opts,
          unitsPerCall: opsPerSample,
          unitName: 'commits',
          beforeSample: () => services.background.settle(),
        },
      );
      await services.background.settle();
      await flushStats();
      const wal = diffWalSnapshots(wal0, await handle.walSnapshot());
      const typedAdded = eventType ? (await countTyped(eventType)) - typed0 : 0;
      const rcptAdded = (await countReceipts()) - rcpt0;
      if (eventType && typedAdded !== ops) {
        throw new Error(`${workload} (${variant}): expected ${ops} ${eventType} events, got ${typedAdded}`);
      }
      payloads.push({
        variant,
        workload,
        stats,
        extra: {
          stack: 'A (Paths 01+06+08)',
          sha256: parityDigest,
          scale,
          committedOps: ops,
          walSyncPerOp: ops > 0 ? wal.walSync / ops : 0,
          walBytesPerOp: ops > 0 ? wal.walBytes / ops : 0,
          eventsPerOp: eventType && ops > 0 ? typedAdded / ops : null,
          receiptsPerOp: rcptAdded > 0 && ops > 0 ? rcptAdded / ops : 0,
          durability: handle.durability,
          ...extra,
        },
      });
    };

    const largeBody = Array.from(
      { length: 400 },
      (_, i) =>
        `Line ${String(i + 1).padStart(3, '0')}: quarterly ledger check passed for item group ${i % 11}.`,
    ).join('\n');

    await benchOp('stackA.sendMessage', 1, 'message.posted', () =>
      services.pipeline.commit(
        sendMessage as never,
        { conversationId: chats.team, text: `Combined check ${rng.hex(4)}: totals verified.` },
        { burrowId, actorId: personId },
      ),
    );

    await benchOp('stackA.deviceSendMessage', 1, 'message.posted', async () => {
      device.client.received.length = 0;
      const answer = await device.client.request('messages.send', {
        params: { burrow: 'burrow-hq', conversationId: chats.team },
        body: { text: `Combined device ${rng.hex(4)}: totals verified.` },
      });
      if (answer.t !== 'result') throw new Error(`device send failed: ${JSON.stringify(answer)}`);
      device.client.received.length = 0;
      return answer;
    });

    await benchOp(
      'stackA.sendMessageLarge',
      1,
      'message.posted',
      () =>
        services.pipeline.commit(
          sendMessage as never,
          { conversationId: chats.team, text: `Large ${rng.hex(4)}\n${largeBody}` },
          { burrowId, actorId: personId },
        ),
      { bodyBytes: Buffer.byteLength(largeBody, 'utf8') },
    );

    await benchOp('stackA.runLogLines', 1, 'run.log', () =>
      services.pipeline.commit(
        runLogLines as never,
        { run: runNumber, lines: [`$ check ${rng.hex(4)}`, 'ok'] },
        { burrowId, actorId: agentId },
      ),
    );

    await benchOp('stackA.concurrent8RunLog', 8, 'run.log', () =>
      Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          services.pipeline.commit(
            runLogLines as never,
            { run: runNumber, lines: [`$ shard ${i} ${rng.hex(3)}`, 'ok'] },
            { burrowId, actorId: agentId },
          ),
        ),
      ),
    );

    await benchOp('stackA.writeThenRead.selective', 1, 'message.posted', async () => {
      await services.pipeline.commit(
        sendMessage as never,
        { conversationId: chats.team, text: `Deploy update ${rng.hex(4)} for kubernetes gateway.` },
        { burrowId, actorId: personId },
      );
      await Promise.all([readUnreadRoots(), readPersonCounts(), readSearch('kubernetes')]);
    });

    await benchOp('stackA.writeThenRead.broad', 1, 'message.posted', async () => {
      await services.pipeline.commit(
        sendMessage as never,
        { conversationId: chats.team, text: `Daily team check ${rng.hex(4)} completed.` },
        { burrowId, actorId: personId },
      );
      await Promise.all([readUnreadRoots(), readPersonCounts(), readSearch('team')]);
    });

    // Spot-check chain still has all appended events valid.
    const appendedTotal = await countEvents();
    if (appendedTotal <= 0) throw new Error(`${variant}: expected appended events > 0`);
    console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
  } finally {
    services.pipeline = origPipeline;
    await device.close();
    await commitWorld.close();
    await handle.drop();
  }
}

/* Stack B worker (Paths 02 + 03 + 04 + 12 on Node 24 V8, jitless client codec) ------------------------------- */

async function runStackBWorker(variant: 'baseline' | 'integrated', quick: boolean, checkOnly: boolean) {
  const { z } = await import('zod');
  z.config({ jitless: true });

  const [
    { deflateRawSync },
    { inboxRows },
    { mergeLogLines },
    { DeflateError, inflateRawLimited },
    { SESSION_MAX_DECOMPRESSED_CONTROL_BYTES },
    { decodeApplianceMessage, encodeSessionMessage, SessionEncodeError },
    { secureByteStream },
    { EN },
    { clearPhraseMemo, localizeTree, localizeTreeUncached },
    { localizeTreeBaseline },
    { decodeApplianceMessageBaseline, encodeSessionMessageBaseline, inflateRawLimitedBaseline },
    { secureByteStreamBaseline },
    { inboxRowsBaseline, mergeLogLinesBaseline },
    { HOME_LIMITS_COPY },
    { connect },
  ] = await Promise.all([
    import('node:zlib'),
    import('../../packages/client/src/chat/inbox.ts'),
    import('../../packages/client/src/query/reducers.ts'),
    import('../../packages/protocol/src/deflate.ts'),
    import('../../packages/protocol/src/limits.ts'),
    import('../../packages/protocol/src/session/codec.ts'),
    import('../../packages/secure-channel/src/index.ts'),
    import('../../apps/server/src/i18n/catalog.ts'),
    import('../../apps/server/src/i18n/phrases.ts'),
    import('./baselines/02-home-overview-baseline.ts'),
    import('./baselines/03-protocol-codec-baseline.ts'),
    import('./baselines/04-noise-transport-baseline.ts'),
    import('./baselines/12-client-inbox-baseline.ts'),
    import('./prototypes/02-home-overview.ts'),
    import('./prototypes/04-noise-transport.ts'),
  ]);

  const staticPhrases: string[] = (Object.values(EN) as unknown[]).filter(
    (v): v is string => typeof v === 'string' && !v.includes('{'),
  );
  const buildOverviewTree = (targetBytes: number) => {
    const items: Array<{ id: string; title: string; detail: string; status: string; note: string }> = [];
    let i = 0;
    while (items.length < 40 || JSON.stringify(items).length < targetBytes) {
      const p1 = staticPhrases[i % staticPhrases.length] ?? 'Everything is running.';
      const p2 = staticPhrases[(i * 7 + 3) % staticPhrases.length] ?? 'Up to date.';
      const p3 = staticPhrases[(i * 13 + 5) % staticPhrases.length] ?? 'Ready';
      items.push({
        id: `item_${i}`,
        title: p1,
        detail: p2,
        status: p3,
        note: `Service ${i} on 10.100.${Math.floor(i / 250) % 250}.${(i % 250) + 1}`,
      });
      i += 1;
    }
    return {
      things: items.slice(0, Math.floor(items.length / 2)),
      needsYouList: items.slice(Math.floor(items.length / 2)),
    };
  };

  const buildInbox = (count: number) => {
    const rng = new SeededRng(0x12c0ab00 + count);
    const nowMs = Date.UTC(2026, 11, 15, 12, 0, 0);
    const me = 'usr_owner_1';
    const agentId = 'agt_dusty_1';
    const threads = [];
    const unread = new Map<string, number>();
    for (let i = 0; i < count; i++) {
      const ageMs =
        i < count * 0.4
          ? rng.int(60_000, 8 * 3600_000)
          : i < count * 0.75
            ? rng.int(1, 6) * 86_400_000 + rng.int(0, 43_200_000)
            : rng.int(8, 90) * 86_400_000;
      const lastAt = new Date(nowMs - ageMs).toISOString();
      const rootId = `msg_root_${String(i).padStart(4, '0')}`;
      threads.push({
        conversationId: 'conv_chat_main',
        room: 'chat' as const,
        rootId,
        authorId: i % 5 !== 0 ? me : 'usr_other_2',
        text: `Check https://status.example.com/svc-${i} latency and backup status`,
        createdAt: new Date(nowMs - ageMs - 1_800_000).toISOString(),
        replyCount: i % 8,
        lastAt,
        working: i % 17 === 0,
        waiting: i % 23 === 0,
        handedOver: i % 29 === 0,
        last:
          i % 11 === 0
            ? undefined
            : {
                authorId: i % 3 !== 0 ? agentId : me,
                text: i % 3 !== 0 ? `Completed check on node-${i % 10}.example.com.` : 'Thanks.',
                at: lastAt,
              },
        repo:
          i % 4 === 0 ? { fullName: `org/whombat-${i % 6}`, name: `whombat-${i % 6}`, iconUrl: null } : null,
        title: i % 3 === 0 ? { text: `Cluster check ${i}`, by: 'person' as const } : null,
        job: i % 7 === 0 ? { outcome: 'completed' as const, endedAt: lastAt } : null,
      });
      if (i % 6 === 0) unread.set(rootId, (i % 4) + 1);
    }
    return {
      threads,
      unread,
      options: {
        me,
        agentId,
        agentName: 'Dusty',
        nameOf: (id: string) => (id === 'usr_other_2' ? 'Sam' : null),
        now: nowMs,
        timeZone: 'Europe/Amsterdam',
        openRootId: threads[0]?.rootId ?? null,
        locale: 'nl' as const,
      },
    };
  };

  const buildLogs = (existing: number, incoming: number) => {
    const baseMs = Date.UTC(2026, 11, 15, 11, 0, 0);
    const base = Array.from({ length: existing }, (_, i) => ({
      seq: i + 1,
      at: new Date(baseMs + i * 100).toISOString(),
      text: `$ step ${i + 1}: check 10.100.0.${(i % 200) + 1}`,
    }));
    const overlap = Math.min(4, existing);
    const inc = Array.from({ length: incoming }, (_, i) => ({
      seq: existing - overlap + 1 + i,
      at: new Date(baseMs + (existing - overlap + i) * 100).toISOString(),
      text: `ok step ${existing - overlap + 1 + i}`,
    }));
    return { base, inc };
  };

  const ordinaryTree = buildOverviewTree(50_000);
  const largeTree = buildOverviewTree(400_000);
  const ordinaryInbox = buildInbox(200);
  const largeInbox = buildInbox(1000);
  const ordinaryLogs = buildLogs(495, 12);
  const largeLogs = buildLogs(4950, 120);
  const locOpts = { max: HOME_LIMITS_COPY };

  const locWarm = (t: unknown) =>
    variant === 'baseline' ? localizeTreeBaseline(t, 'nl-NL', locOpts) : localizeTree(t, 'nl-NL', locOpts);
  const locCold = (t: unknown) =>
    variant === 'baseline'
      ? localizeTreeBaseline(t, 'nl-NL', locOpts)
      : localizeTreeUncached(t, 'nl-NL', locOpts);
  const enc = variant === 'baseline' ? encodeSessionMessageBaseline : encodeSessionMessage;
  const inf = variant === 'baseline' ? inflateRawLimitedBaseline : inflateRawLimited;
  const dec = variant === 'baseline' ? decodeApplianceMessageBaseline : decodeApplianceMessage;
  const mkStream = variant === 'baseline' ? secureByteStreamBaseline : secureByteStream;
  const inboxFn = variant === 'baseline' ? inboxRowsBaseline : inboxRows;
  const mergeFn = variant === 'baseline' ? mergeLogLinesBaseline : mergeLogLines;

  // Verify identical failure behavior in both baseline and integrated variants.
  const bomb = deflateRawSync(new Uint8Array(64 * 1024));
  let bombCode = 'none';
  try {
    inf(bomb, 1024);
  } catch (err) {
    bombCode = err instanceof DeflateError ? err.code : `other:${String(err)}`;
  }
  if (bombCode !== 'too_large')
    throw new Error(`${variant}: expected DeflateError too_large, got ${bombCode}`);
  let nanRejected = false;
  try {
    enc({ t: 'result', id: 'req_bad_payload_0001', kind: 'ok', output: { x: Number.NaN } } as never);
  } catch (err) {
    nanRejected = err instanceof SessionEncodeError;
  }
  if (!nanRejected) throw new Error(`${variant}: expected SessionEncodeError for NaN`);
  const badUtf8 = dec(new Uint8Array([0x7b, 0xff, 0x7d]));
  if (badUtf8.ok) throw new Error(`${variant}: expected decode failure on invalid UTF-8`);

  const { initiator, responder } = await connect(false, { receiveWindowBytes: 4 * MiB });
  const outStream = mkStream(responder, { highWaterBytes: 2 * MiB });
  const inStream = mkStream(initiator, { highWaterBytes: 2 * MiB });

  const roundTripBytes = async (payload: Uint8Array, chunkWidth: number): Promise<Uint8Array> => {
    const out = new Uint8Array(payload.length);
    const send = async () => {
      for (let pos = 0; pos < payload.length; pos += chunkWidth) {
        if (!outStream.write(payload.subarray(pos, pos + chunkWidth))) {
          await outStream.drained();
        }
      }
      await outStream.drained();
    };
    const recv = async () => {
      let got = 0;
      while (got < payload.length) {
        const piece = await inStream.read();
        if (!piece) throw new Error('unexpected EOF on Noise stream');
        out.set(piece, got);
        got += piece.length;
      }
    };
    await Promise.all([send(), recv()]);
    return out;
  };

  const runWire = async (tree: unknown, uncached: boolean) => {
    const localized = uncached ? locCold(tree) : locWarm(tree);
    const frame = enc(
      { t: 'result', id: 'req_home_overview_0001', kind: 'ok', output: localized } as never,
      SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
    );
    const compressed = deflateRawSync(frame, { level: 1 });
    const received = await roundTripBytes(compressed, 512);
    const inflated = inf(received, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES);
    const decoded = dec(inflated, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES);
    if (!decoded.ok) throw new Error(`${variant}: decode failed`);
    return decoded.message;
  };

  clearPhraseMemo();
  const sampleLoc = locWarm(ordinaryTree);
  if (JSON.stringify(sampleLoc) === JSON.stringify(ordinaryTree)) {
    throw new Error(`${variant}: Dutch localization did not change any strings in ordinaryTree`);
  }
  const digests = {
    wireOrdWarm: sha256Hex(JSON.stringify(await runWire(ordinaryTree, false))),
    wireOrdCold: sha256Hex(JSON.stringify(await runWire(ordinaryTree, true))),
    wireLargeWarm: sha256Hex(JSON.stringify(await runWire(largeTree, false))),
    clientOrd: sha256Hex(
      JSON.stringify({
        rows: inboxFn(ordinaryInbox.threads, ordinaryInbox.unread, ordinaryInbox.options),
        logs: mergeFn(ordinaryLogs.base, ordinaryLogs.inc, 500),
      }),
    ),
    clientLarge: sha256Hex(
      JSON.stringify({
        rows: inboxFn(largeInbox.threads, largeInbox.unread, largeInbox.options),
        logs: mergeFn(largeLogs.base, largeLogs.inc, 5000),
      }),
    ),
    failures: { bombCode, nanRejected, badUtf8Ok: badUtf8.ok },
  };

  if (checkOnly) {
    await outStream.close();
    console.log(`__CHECK_JSON__${JSON.stringify({ stack: 'B', variant, ok: true, digests })}`);
    return;
  }

  const asyncOpts = quick
    ? { warmupRuns: 2, minSamples: 5, maxSamples: 10, minWallMs: 40, maxWallMs: 1200 }
    : { warmupRuns: 6, minSamples: 20, maxSamples: 80, minWallMs: 800, maxWallMs: 4000 };
  const syncOpts = quick
    ? { warmupRuns: 2, minSamples: 6, maxSamples: 20, minWallMs: 40, maxWallMs: 1000 }
    : { warmupRuns: 8, minSamples: 25, maxSamples: 150, minWallMs: 600, maxWallMs: 4000 };

  const payloads: WorkerPayload[] = [];
  const push = (
    workload: string,
    stats: SampleStats,
    sha256: string,
    extra: Record<string, unknown> = {},
  ) => {
    payloads.push({
      variant,
      workload,
      stats,
      extra: { stack: 'B (Paths 02+03+04+12)', platform: 'node-v8-web', sha256, ...extra },
    });
  };

  push(
    'stackB.wire.nl.ordinary.warm',
    await measureWorkload(() => runWire(ordinaryTree, false), asyncOpts),
    digests.wireOrdWarm,
    { rawJsonBytes: JSON.stringify(ordinaryTree).length },
  );
  push(
    'stackB.wire.nl.ordinary.uncached',
    await measureWorkload(() => runWire(ordinaryTree, true), asyncOpts),
    digests.wireOrdCold,
    { rawJsonBytes: JSON.stringify(ordinaryTree).length },
  );
  push(
    'stackB.wire.nl.large.warm',
    await measureWorkload(() => runWire(largeTree, false), asyncOpts),
    digests.wireLargeWarm,
    { rawJsonBytes: JSON.stringify(largeTree).length },
  );
  push(
    'stackB.client.nl.ordinary',
    await measureSyncWorkload(() => {
      const r = inboxFn(ordinaryInbox.threads, ordinaryInbox.unread, ordinaryInbox.options);
      const l = mergeFn(ordinaryLogs.base, ordinaryLogs.inc, 500);
      return r.length + l.length;
    }, syncOpts),
    digests.clientOrd,
    { threads: 200, logCap: 500 },
  );
  push(
    'stackB.client.nl.large',
    await measureSyncWorkload(() => {
      const r = inboxFn(largeInbox.threads, largeInbox.unread, largeInbox.options);
      const l = mergeFn(largeLogs.base, largeLogs.inc, 5000);
      return r.length + l.length;
    }, syncOpts),
    digests.clientLarge,
    { threads: 1000, logCap: 5000 },
  );
  push(
    'stackB.endToEnd.nl.ordinary',
    await measureWorkload(async () => {
      const d = await runWire(ordinaryTree, false);
      const r = inboxFn(ordinaryInbox.threads, ordinaryInbox.unread, ordinaryInbox.options);
      const l = mergeFn(ordinaryLogs.base, ordinaryLogs.inc, 500);
      return [d, r.length, l.length];
    }, asyncOpts),
    sha256Hex(`${digests.wireOrdWarm}:${digests.clientOrd}`),
  );
  push(
    'stackB.endToEnd.nl.large',
    await measureWorkload(async () => {
      const d = await runWire(largeTree, false);
      const r = inboxFn(largeInbox.threads, largeInbox.unread, largeInbox.options);
      const l = mergeFn(largeLogs.base, largeLogs.inc, 5000);
      return [d, r.length, l.length];
    }, asyncOpts),
    sha256Hex(`${digests.wireLargeWarm}:${digests.clientLarge}`),
  );

  await outStream.close();
  console.log(`__PERF_JSON__${JSON.stringify(payloads)}`);
}

/* Orchestrator ------------------------------------------------------------------------------------------------ */

interface CombinedComparison {
  workload: string;
  stack: string;
  rounds: number;
  processesPerVariant: number;
  baselineMedianMs: number;
  baselineP95Ms: number;
  baselineColdMs: number;
  baselineGcUsPerOp: number;
  baselineMaxRssMiB: number;
  baselineOpsPerSec: number;
  candidateMedianMs: number;
  candidateP95Ms: number;
  candidateColdMs: number;
  candidateGcUsPerOp: number;
  candidateMaxRssMiB: number;
  candidateOpsPerSec: number;
  speedupMedian: number;
  speedupCi95Low: number;
  speedupCi95High: number;
  noiseFloorRatio: number;
  exceedsNoiseFloor: boolean;
  paritySha256: string;
  baselineExtra?: Record<string, unknown>;
  candidateExtra?: Record<string, unknown>;
}

async function runCheckProcess(
  bundlePath: string,
  stack: 'stack-a' | 'stack-b',
  variant: 'baseline' | 'integrated',
) {
  const { stdout } = await execFileAsync(
    process.execPath,
    ['--expose-gc', bundlePath, '--worker', stack, '--variant', variant, '--check'],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, NODE_ENV: 'production', WB_PERF_IMPORT_ONLY: '1' },
      maxBuffer: 16 * 1024 * 1024,
      timeout: 300_000,
    },
  );
  const marker = '__CHECK_JSON__';
  const idx = stdout.lastIndexOf(marker);
  if (idx < 0) throw new Error(`Missing ${marker} from ${stack} ${variant}:\n${stdout.slice(0, 1500)}`);
  return JSON.parse(stdout.slice(idx + marker.length).trim()) as Record<string, unknown>;
}

async function runAbbaStack(
  stack: 'stack-a' | 'stack-b',
  baseBundle: string,
  intBundle: string,
  rounds: number,
  quick: boolean,
  timeoutMs: number,
): Promise<CombinedComparison[]> {
  const rng = new SeededRng(stack === 'stack-a' ? 0xa010608 : 0xb020304);
  const baseByWl = new Map<string, WorkerPayload[][]>();
  const candByWl = new Map<string, WorkerPayload[][]>();
  const allBase = new Map<string, WorkerPayload[]>();
  const allCand = new Map<string, WorkerPayload[]>();

  for (let r = 0; r < rounds; r++) {
    const order: Array<'baseline' | 'integrated'> =
      (rng.u32() & 1) === 0
        ? ['baseline', 'integrated', 'integrated', 'baseline']
        : ['integrated', 'baseline', 'baseline', 'integrated'];
    const rBase = new Map<string, WorkerPayload[]>();
    const rCand = new Map<string, WorkerPayload[]>();
    for (const v of order) {
      const bundle = v === 'baseline' ? baseBundle : intBundle;
      const args = ['--worker', stack, '--variant', v, ...(quick ? ['--quick'] : [])];
      const rows = await runWorkerProcess(bundle, args, { WB_PERF_IMPORT_ONLY: '1' }, timeoutMs);
      for (const row of rows) {
        const target = v === 'baseline' ? rBase : rCand;
        const list = target.get(row.workload) ?? [];
        list.push(row);
        target.set(row.workload, list);
        const total = v === 'baseline' ? allBase : allCand;
        const tlist = total.get(row.workload) ?? [];
        tlist.push(row);
        total.set(row.workload, tlist);
      }
    }
    for (const [wl, list] of rBase) {
      const arr = baseByWl.get(wl) ?? [];
      arr.push(list);
      baseByWl.set(wl, arr);
    }
    for (const [wl, list] of rCand) {
      const arr = candByWl.get(wl) ?? [];
      arr.push(list);
      candByWl.set(wl, arr);
    }
  }

  const out: CombinedComparison[] = [];
  for (const [wl, bRounds] of baseByWl) {
    const cRounds = candByWl.get(wl) ?? [];
    const bMedians = bRounds.map((pair) =>
      quantile(
        pair.map((p) => p.stats.medianMs).sort((a, b) => a - b),
        0.5,
      ),
    );
    const cMedians = cRounds.map((pair) =>
      quantile(
        pair.map((p) => p.stats.medianMs).sort((a, b) => a - b),
        0.5,
      ),
    );
    const aaRatios = bRounds.map((pair) => {
      const a = pair[0]?.stats.medianMs ?? 1;
      const b = pair[1]?.stats.medianMs ?? 1;
      return a >= b ? a / Math.max(b, 1e-12) : b / Math.max(a, 1e-12);
    });
    const noiseFloor = Math.max(
      1.03,
      quantile(
        [...aaRatios].sort((a, b) => a - b),
        0.95,
      ),
    );
    const bAll = allBase.get(wl) ?? [];
    const cAll = allCand.get(wl) ?? [];
    const med = (xs: number[]) =>
      quantile(
        [...xs].sort((a, b) => a - b),
        0.5,
      );
    const bP95 = med(bAll.map((p) => p.stats.p95Ms));
    const cP95 = med(cAll.map((p) => p.stats.p95Ms));
    const cmp = compareProcessMedians(bMedians, cMedians, bP95, cP95, noiseFloor);
    const bSha = String(bAll[0]?.extra?.sha256 ?? '');
    const cSha = String(cAll[0]?.extra?.sha256 ?? '');
    if (bSha && cSha && bSha !== cSha) {
      throw new Error(`Parity SHA-256 mismatch on ${wl}: baseline=${bSha} integrated=${cSha}`);
    }
    const gcUs = (s: SampleStats) => (s.totalOps > 0 ? (s.gc.durationMs * 1000) / s.totalOps : 0);
    const sanitizeExtra = (e: Record<string, unknown> | undefined) => {
      if (!e) return undefined;
      const copy = { ...e };
      delete copy.sha256;
      return copy;
    };
    const row: CombinedComparison = {
      workload: wl,
      stack: String(bAll[0]?.extra?.stack ?? stack),
      rounds,
      processesPerVariant: bAll.length,
      baselineMedianMs: cmp.baselineMedianMs,
      baselineP95Ms: bP95,
      baselineColdMs: med(bAll.map((p) => p.stats.coldFirstMs)),
      baselineGcUsPerOp: med(bAll.map((p) => gcUs(p.stats))),
      baselineMaxRssMiB: med(bAll.map((p) => p.stats.peakRssBytes / MiB)),
      baselineOpsPerSec: med(bAll.map((p) => p.stats.opsPerSec)),
      candidateMedianMs: cmp.candidateMedianMs,
      candidateP95Ms: cP95,
      candidateColdMs: med(cAll.map((p) => p.stats.coldFirstMs)),
      candidateGcUsPerOp: med(cAll.map((p) => gcUs(p.stats))),
      candidateMaxRssMiB: med(cAll.map((p) => p.stats.peakRssBytes / MiB)),
      candidateOpsPerSec: med(cAll.map((p) => p.stats.opsPerSec)),
      speedupMedian: cmp.speedupMedian,
      speedupCi95Low: cmp.speedupCi95Low,
      speedupCi95High: cmp.speedupCi95High,
      noiseFloorRatio: noiseFloor,
      exceedsNoiseFloor: cmp.exceedsNoiseFloor,
      paritySha256: bSha,
      baselineExtra: sanitizeExtra(bAll[0]?.extra),
      candidateExtra: sanitizeExtra(cAll[0]?.extra),
    };
    out.push(row);
    const fmt = (ms: number) =>
      ms >= 100 ? `${ms.toFixed(1)} ms` : ms >= 1 ? `${ms.toFixed(2)} ms` : `${(ms * 1000).toFixed(1)} µs`;
    console.log(
      `  [${wl}] ${fmt(row.baselineMedianMs)} -> ${fmt(row.candidateMedianMs)} | ` +
        `${row.speedupMedian.toFixed(2)}x [${row.speedupCi95Low.toFixed(2)}x, ${row.speedupCi95High.toFixed(2)}x] ` +
        `(noise ${row.noiseFloorRatio.toFixed(2)}x) [${row.exceedsNoiseFloor ? 'PASS' : 'NOISE'}] sha=${bSha.slice(0, 12)}`,
    );
  }
  return out;
}

async function execQuiet(cmd: string, args: readonly string[]): Promise<string> {
  try {
    return (await execFileAsync(cmd, [...args], { cwd: REPO_ROOT, timeout: 10_000 })).stdout.trim();
  } catch {
    return 'unknown';
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const workerIdx = argv.indexOf('--worker');
  const quick = argv.includes('--quick');
  const checkOnly = argv.includes('--check');
  const skipPg = argv.includes('--skip-pg');

  if (workerIdx >= 0) {
    const stack = argv[workerIdx + 1];
    const variant = argv[argv.indexOf('--variant') + 1] as 'baseline' | 'integrated';
    if (variant !== 'baseline' && variant !== 'integrated') throw new Error(`invalid --variant ${variant}`);
    if (stack === 'stack-a') await runStackAWorker(variant, quick, checkOnly);
    else if (stack === 'stack-b') await runStackBWorker(variant, quick, checkOnly);
    else throw new Error(`invalid --worker ${stack}`);
    process.exit(0);
  }

  const roundsIdx = argv.indexOf('--rounds');
  const rounds =
    roundsIdx >= 0 ? Math.max(1, Number.parseInt(argv[roundsIdx + 1] ?? '5', 10)) : quick ? 1 : 5;
  const outIdx = argv.indexOf('--out');
  const outPath = outIdx >= 0 && argv[outIdx + 1] ? resolve(argv[outIdx + 1] as string) : null;

  console.log(`[perf-combined] Bundling baseline (Noble sign shim) and integrated workers...`);
  const [baseBundle, intBundle] = await Promise.all([bundleSelf(true), bundleSelf(false)]);
  try {
    if (checkOnly) {
      const bBase = await runCheckProcess(baseBundle.bundlePath, 'stack-b', 'baseline');
      const bInt = await runCheckProcess(intBundle.bundlePath, 'stack-b', 'integrated');
      if (JSON.stringify(bBase.digests) !== JSON.stringify(bInt.digests)) {
        throw new Error(`Stack B equivalence mismatch:\n${JSON.stringify({ bBase, bInt }, null, 2)}`);
      }
      console.log('[perf-combined] Stack B (Paths 02+03+04+12) equivalence & failure parity: PASS');
      if (!skipPg && process.env.PERF_DATABASE_URL) {
        const aBase = await runCheckProcess(baseBundle.bundlePath, 'stack-a', 'baseline');
        const aInt = await runCheckProcess(intBundle.bundlePath, 'stack-a', 'integrated');
        if (aBase.parityDigest !== aInt.parityDigest || aBase.afterDigest !== aInt.afterDigest) {
          throw new Error(`Stack A equivalence mismatch:\n${JSON.stringify({ aBase, aInt }, null, 2)}`);
        }
        console.log(
          '[perf-combined] Stack A (Paths 01+06+08) equivalence, chain verify & failure parity: PASS',
        );
      } else {
        console.log('[perf-combined] Stack A skipped (--skip-pg or PERF_DATABASE_URL unset)');
      }
      return;
    }

    const comparisons: CombinedComparison[] = [];
    if (!skipPg && process.env.PERF_DATABASE_URL) {
      console.log(`\n=== Combined Stack A: Paths 01 + 06 + 08 (PG17 fsync=on, rounds=${rounds}) ===`);
      comparisons.push(
        ...(await runAbbaStack(
          'stack-a',
          baseBundle.bundlePath,
          intBundle.bundlePath,
          rounds,
          quick,
          360_000,
        )),
      );
    } else {
      console.log('\n=== Combined Stack A: SKIPPED (--skip-pg or PERF_DATABASE_URL unset) ===');
    }
    console.log(`\n=== Combined Stack B: Paths 02 + 03 + 04 + 12 (Node V8 jitless, rounds=${rounds}) ===`);
    comparisons.push(
      ...(await runAbbaStack('stack-b', baseBundle.bundlePath, intBundle.bundlePath, rounds, quick, 240_000)),
    );

    const cpuInfo = cpus();
    const report = {
      meta: {
        timestamp: new Date().toISOString(),
        gitSha: await execQuiet('git', ['rev-parse', 'HEAD']),
        baselineRef: '711b14c57c29dadedd3883ebf942cdc7953d81eb',
        nodeVersion: process.version,
        cpuModel: cpuInfo[0]?.model ?? 'unknown',
        cpuThreads: cpuInfo.length,
        totalMemoryGiB: Number((totalmem() / 1024 ** 3).toFixed(1)),
        rounds,
        quick,
      },
      comparisons,
    };
    if (outPath) {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      console.log(`\n[perf-combined] Wrote report to ${outPath}`);
    }
  } finally {
    baseBundle.cleanup();
    intBundle.cleanup();
  }
}

export async function runCombinedCheck(options: { skipPg?: boolean } = {}): Promise<void> {
  const [baseBundle, intBundle] = await Promise.all([bundleSelf(true), bundleSelf(false)]);
  try {
    const bBase = await runCheckProcess(baseBundle.bundlePath, 'stack-b', 'baseline');
    const bInt = await runCheckProcess(intBundle.bundlePath, 'stack-b', 'integrated');
    if (JSON.stringify(bBase.digests) !== JSON.stringify(bInt.digests)) {
      throw new Error(`Stack B equivalence mismatch:\n${JSON.stringify({ bBase, bInt }, null, 2)}`);
    }
    if (!options.skipPg) {
      if (!process.env.PERF_DATABASE_URL) {
        throw new Error('PERF_DATABASE_URL must be set to run Stack A equivalence check');
      }
      const aBase = await runCheckProcess(baseBundle.bundlePath, 'stack-a', 'baseline');
      const aInt = await runCheckProcess(intBundle.bundlePath, 'stack-a', 'integrated');
      if (aBase.parityDigest !== aInt.parityDigest || aBase.afterDigest !== aInt.afterDigest) {
        throw new Error(`Stack A equivalence mismatch:\n${JSON.stringify({ aBase, aInt }, null, 2)}`);
      }
    }
  } finally {
    baseBundle.cleanup();
    intBundle.cleanup();
  }
}

const isWorker = process.argv.includes('--worker');
const isDirect = Boolean(
  process.argv[1] &&
    (() => {
      try {
        return realpathSync(resolve(process.argv[1] as string)) === SELF_PATH;
      } catch {
        return false;
      }
    })(),
);
if (isWorker || isDirect) {
  await main();
}
