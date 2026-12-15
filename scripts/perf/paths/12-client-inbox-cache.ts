/**
 * Path 12 benchmark worker: Integrated Client Inbox Rows, Immutable Log Merge, and Persisted Saved Reads.
 *
 * All outputs are explicitly labeled `platform: 'node-v8-web'` (never extrapolated to mobile Hermes).
 *
 * Variants:
 * - `baseline`: Frozen pre-optimization `inboxRowsBaseline` & `mergeLogLinesBaseline` (`scripts/perf/baselines/12-client-inbox-baseline.ts`)
 *   and unmodified `collectSavedReads` + `serializeSavedReads`.
 * - `12a`: Actual integrated production `@whombat/client` `inboxRows` (cached deep-frozen `clientTree` +
 *   DST-safe `DoneWhenFormatter`) + integrated immutable `mergeLogLines` (unmodified `savedReads`).
 * - `12b`: Integrated `inboxRows` & `mergeLogLines` + experimental `SavedReadsJsonCache` prototype (held out
 *   of production due to p95/GC regression).
 */

import { QueryClient } from '@tanstack/query-core';
import { type InboxRowOptions, inboxRows } from '@whombat/client/chat/inbox';
import { QUERY_ROOT } from '@whombat/client/query/keys';
import { mergeLogLines } from '@whombat/client/query/reducers';
import { collectSavedReads, SAVED_READ_ENDPOINTS, savedReadPolicy } from '@whombat/client/query/savedReads';
import type { ChatThread, RunLogLine } from '@whombat/core';
import { inboxRowsBaseline, mergeLogLinesBaseline } from '../baselines/12-client-inbox-baseline.ts';
import { measureSyncWorkload } from '../lib/harness.ts';
import { SeededRng } from '../lib/prng.ts';
import type { WorkerPayload } from '../lib/runner-process.ts';
import {
  collectSavedReadsFast,
  SavedReadsJsonCache,
  serializeSavedReads,
  WEB_SNAPSHOT_MAX_CHARS,
} from '../prototypes/12-client-inbox-cache.ts';

const PLATFORM_LABEL = 'node-v8-web';

function parseArgs(argv: readonly string[]): { variant: string; quick: boolean } {
  let variant = 'baseline';
  let quick = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--variant' && argv[i + 1]) {
      variant = argv[i + 1] as string;
      i++;
    } else if (argv[i] === '--quick') {
      quick = true;
    }
  }
  return { variant, quick };
}

function buildInboxFixture(
  rng: SeededRng,
  threadCount: number,
  nowMs: number,
): { threads: ChatThread[]; unread: Map<string, number>; options: InboxRowOptions } {
  const me = 'usr_owner_1';
  const agentId = 'agt_dusty_1';
  const threads: ChatThread[] = [];
  const unread = new Map<string, number>();

  for (let i = 0; i < threadCount; i++) {
    // Spread timestamps across today (40%), this week (35%), and older dates (25%).
    let ageMs: number;
    if (i < threadCount * 0.4) ageMs = rng.int(60_000, 8 * 3600_000);
    else if (i < threadCount * 0.75) ageMs = rng.int(1, 6) * 86_400_000 + rng.int(0, 43_200_000);
    else ageMs = rng.int(8, 90) * 86_400_000;

    const lastAt = new Date(nowMs - ageMs).toISOString();
    const createdAt = new Date(nowMs - ageMs - 1_800_000).toISOString();
    const rootId = `msg_root_${String(i).padStart(4, '0')}`;
    const lastIsAgent = i % 3 !== 0;
    const authorIsMe = i % 5 !== 0;

    threads.push({
      conversationId: 'conv_chat_main',
      room: 'chat',
      rootId,
      authorId: authorIsMe ? me : 'usr_other_2',
      text: `Check https://status.example.com/svc-${i} latency and backup status`,
      createdAt,
      replyCount: i % 8,
      lastAt,
      working: i % 17 === 0,
      waiting: i % 23 === 0,
      handedOver: i % 29 === 0,
      last:
        i % 11 === 0
          ? undefined
          : {
              authorId: lastIsAgent ? agentId : me,
              text: lastIsAgent
                ? `Completed check on https://node-${i % 10}.example.com — all healthy.`
                : 'Thanks, please archive the report.',
              at: lastAt,
            },
      repo:
        i % 4 === 0 ? { fullName: `org/whombat-${i % 6}`, name: `whombat-${i % 6}`, iconUrl: null } : null,
      title: i % 3 === 0 ? { text: `Cluster check ${i} · whombat-${i % 6}`, by: 'person' } : null,
      job: i % 7 === 0 ? { outcome: 'completed', endedAt: lastAt } : null,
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
      nameOf: (id) => (id === 'usr_other_2' ? 'Sam' : null),
      now: nowMs,
      timeZone: 'Europe/Amsterdam',
      openRootId: threads[0]?.rootId ?? null,
      locale: 'nl',
    },
  };
}

function buildSavedReadsClient(rng: SeededRng): {
  qc: QueryClient;
  opened: Map<string, number>;
  mutatedConvKey: readonly [string, string, Record<string, unknown>, Record<string, unknown>];
  snapshotChars: number;
} {
  const qc = new QueryClient();
  const baseTs = Date.UTC(2026, 6, 15, 12, 0, 0);

  qc.setQueryData([QUERY_ROOT, 'me.get', {}, {}], { id: 'usr_1', name: 'Alice', locale: 'en' });
  qc.setQueryData([QUERY_ROOT, 'agent.get', {}, {}], { id: 'agt_1', name: 'Dusty', status: 'ready' });

  // Home overview with pinned widgets (~25 KB after thinning).
  const widgets = Array.from({ length: 4 }, (_, w) => ({
    id: `w_${w}`,
    label: `Host ${w} CPU`,
    points: Array.from({ length: 180 }, (_, p) => ({ t: baseTs - p * 60_000, v: (p * 7 + w * 13) % 100 })),
  }));
  qc.setQueryData([QUERY_ROOT, 'home.overview', {}, {}], {
    widgets,
    updatedAt: new Date(baseTs).toISOString(),
  });

  // Threads list (~35 KB)
  const threadsList = Array.from({ length: 50 }, (_, i) => ({
    rootId: `msg_r_${i}`,
    text: `Thread ${i} summary discussing deployment on 10.100.0.${(i % 200) + 1} with diagnostics and notes.`,
    lastAt: new Date(baseTs - i * 300_000).toISOString(),
  }));
  qc.setQueryData([QUERY_ROOT, 'chats.threads', {}, { state: 'open' }], { threads: threadsList });

  // 8 conversations (~45 KB each -> ~360 KB total, close to the 450,000-char web snapshot budget).
  const opened = new Map<string, number>();
  let mutatedConvKey: readonly [string, string, Record<string, unknown>, Record<string, unknown>] = [
    QUERY_ROOT,
    'messages.list',
    { conversationId: 'conv_0' },
    {},
  ];

  for (let c = 0; c < 8; c++) {
    const key = [QUERY_ROOT, 'messages.list', { conversationId: `conv_${c}` }, {}] as const;
    if (c === 0) mutatedConvKey = key;
    const messages = Array.from({ length: 85 }, (_, m) => ({
      id: `msg_${c}_${m}`,
      conversationId: `conv_${c}`,
      authorId: m % 2 === 0 ? 'usr_1' : 'agt_1',
      text: `Conversation ${c} message ${m}: verified node-${m % 12}.example.com health, checksum ${rng.hex(16)}, latency 14ms, queue depth 2, memory stable across replicas.`,
      createdAt: new Date(baseTs - (85 - m) * 60_000).toISOString(),
    }));
    qc.setQueryData(key, { messages, hasMore: true });
    // Populate `opened` with the REAL TanStack Query hash!
    const q = qc.getQueryCache().find({ queryKey: key });
    if (q) opened.set(q.queryHash, baseTs - c * 10_000);
  }

  const policy = savedReadPolicy(SAVED_READ_ENDPOINTS);
  const sampleParts = collectSavedReads(qc, policy, { opened });
  const sampleJson = serializeSavedReads(sampleParts, baseTs, WEB_SNAPSHOT_MAX_CHARS);

  return {
    qc,
    opened,
    mutatedConvKey,
    snapshotChars: sampleJson?.length ?? 0,
  };
}

function buildLogFixture(): { baseLines: RunLogLine[]; incomingBatch: RunLogLine[] } {
  const baseMs = Date.UTC(2026, 6, 15, 10, 0, 0);
  const baseLines: RunLogLine[] = Array.from({ length: 495 }, (_, i) => ({
    seq: i + 1,
    at: new Date(baseMs + i * 200).toISOString(),
    text: `$ step ${i + 1}: running check on 10.100.0.${(i % 200) + 1}`,
  }));
  const incomingBatch: RunLogLine[] = Array.from({ length: 12 }, (_, i) => ({
    seq: 496 + i,
    at: new Date(baseMs + (495 + i) * 200).toISOString(),
    text: `✓ check ${496 + i} passed in 12ms`,
  }));
  return { baseLines, incomingBatch };
}

async function main(): Promise<void> {
  const { variant, quick } = parseArgs(process.argv.slice(2));
  const rng = new SeededRng(0x12c11e01);
  const nowMs = Date.UTC(2026, 6, 15, 14, 30, 0);

  const inboxFix = buildInboxFixture(rng, 200, nowMs);
  const savedFix = buildSavedReadsClient(rng);
  const logFix = buildLogFixture();
  const policy = savedReadPolicy(SAVED_READ_ENDPOINTS);

  const opts = quick
    ? { warmupRuns: 3, minSamples: 10, maxSamples: 30, minWallMs: 80, maxWallMs: 1200 }
    : { warmupRuns: 10, minSamples: 35, maxSamples: 200, minWallMs: 500, maxWallMs: 5000 };

  const payloads: WorkerPayload[] = [];

  // 1. inboxRows (200 threads, Dutch locale, Europe/Amsterdam)
  const inboxFn = variant === 'baseline' ? inboxRowsBaseline : inboxRows;
  payloads.push({
    variant,
    workload: 'inbox_rows_200',
    stats: await measureSyncWorkload(() => inboxFn(inboxFix.threads, inboxFix.unread, inboxFix.options), {
      ...opts,
      unitsPerCall: inboxFix.threads.length,
      unitName: 'rows',
    }),
    extra: { platform: PLATFORM_LABEL, threadCount: inboxFix.threads.length, locale: 'nl' },
  });

  // 2. savedReads cold full save (fresh WeakMap cache on every sample)
  payloads.push({
    variant,
    workload: 'saved_reads_cold_save',
    stats: await measureSyncWorkload(
      () => {
        const parts =
          variant === '12b'
            ? collectSavedReadsFast(savedFix.qc, policy, new SavedReadsJsonCache(), {
                opened: savedFix.opened,
              })
            : collectSavedReads(savedFix.qc, policy, { opened: savedFix.opened });
        return serializeSavedReads(parts, nowMs, WEB_SNAPSHOT_MAX_CHARS)?.length ?? 0;
      },
      { ...opts, unitsPerCall: 1, unitName: 'snapshots' },
    ),
    extra: {
      platform: PLATFORM_LABEL,
      budgetChars: WEB_SNAPSHOT_MAX_CHARS,
      snapshotChars: savedFix.snapshotChars,
    },
  });

  // 3. savedReads warm 1-query incremental save (1 conversation updates while others stay unchanged)
  const warmCache = new SavedReadsJsonCache();
  if (variant === '12b') {
    // Prime cache before timing incremental mutations.
    collectSavedReadsFast(savedFix.qc, policy, warmCache, { opened: savedFix.opened });
  }
  let mutSeq = 0;
  payloads.push({
    variant,
    workload: 'saved_reads_warm_1query_save',
    stats: await measureSyncWorkload(
      () => {
        mutSeq += 1;
        const cur = savedFix.qc.getQueryData<{ messages: Record<string, unknown>[]; hasMore: boolean }>(
          savedFix.mutatedConvKey,
        );
        if (cur) {
          savedFix.qc.setQueryData(savedFix.mutatedConvKey, {
            ...cur,
            messages: [
              ...cur.messages.slice(1),
              {
                id: `msg_live_${mutSeq}`,
                conversationId: 'conv_0',
                authorId: 'agt_1',
                text: `Incremental live reply #${mutSeq} on node-1.example.com`,
                createdAt: new Date(nowMs + mutSeq * 1000).toISOString(),
              },
            ],
          });
        }
        const parts =
          variant === '12b'
            ? collectSavedReadsFast(savedFix.qc, policy, warmCache, { opened: savedFix.opened })
            : collectSavedReads(savedFix.qc, policy, { opened: savedFix.opened });
        return serializeSavedReads(parts, nowMs + mutSeq, WEB_SNAPSHOT_MAX_CHARS)?.length ?? 0;
      },
      { ...opts, unitsPerCall: 1, unitName: 'snapshots' },
    ),
    extra: {
      platform: PLATFORM_LABEL,
      budgetChars: WEB_SNAPSHOT_MAX_CHARS,
      snapshotChars: savedFix.snapshotChars,
    },
  });

  // 4. mergeLogLines (495 existing + 12 incoming ascending, cap 500)
  const mergeFn = variant === 'baseline' ? mergeLogLinesBaseline : mergeLogLines;
  payloads.push({
    variant,
    workload: 'merge_log_lines_500_cap',
    stats: await measureSyncWorkload(() => mergeFn(logFix.baseLines, logFix.incomingBatch, 500), {
      ...opts,
      unitsPerCall: logFix.incomingBatch.length,
      unitName: 'lines',
    }),
    extra: {
      platform: PLATFORM_LABEL,
      existingLines: logFix.baseLines.length,
      incomingLines: logFix.incomingBatch.length,
      cap: 500,
    },
  });

  process.stdout.write(`__PERF_JSON__${JSON.stringify(payloads)}\n`);
}

await main();
